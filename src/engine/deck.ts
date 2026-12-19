// Decks (architecture.md §7). Each deck has its own gain stages before the mix:
//
//   source ─► trackGain ─► fade ─► mix
//
// `trackGain` is the per-track loudness stage (4.2's normalization sets it, ADR-222); `fade` is
// the transport's, for crossfades and the element → buffer handoff. Two decks can sound at once
// (a crossfade), so neither stage can live after the mix.
import { SCHEME_MEDIA } from '../shared/constants';

export interface Deck {
  readonly kind: 'element' | 'buffer';
  readonly trackGain: GainNode;
  readonly fade: GainNode;
  readonly trackId: number | null;
  readonly playing: boolean;
  /** Seconds into the track. */
  readonly position: number;
  /** Seconds; 0 while unknown. */
  readonly duration: number;
  /** The position may be off by the format's seek error (ADR-018). */
  readonly approximate: boolean;
  /** `when` is on the AudioContext clock; only the BufferDeck honours it. */
  play(when?: number): Promise<void>;
  pause(): void;
  seek(seconds: number): void;
  onEnded(cb: () => void): void;
}

export const trackUrl = (trackId: number): string => `${SCHEME_MEDIA}://track/${String(trackId)}`;

function stages(ctx: BaseAudioContext, into: AudioNode): { trackGain: GainNode; fade: GainNode } {
  const trackGain = ctx.createGain();
  const fade = ctx.createGain();
  trackGain.connect(fade).connect(into);
  return { trackGain, fade };
}

/**
 * MediaElementDeck: an <audio> element through a MediaElementAudioSourceNode. Streams and starts
 * fast; its timing is not on the audio clock.
 */
export class MediaElementDeck implements Deck {
  readonly kind = 'element';
  readonly trackGain: GainNode;
  readonly fade: GainNode;
  readonly element = new Audio();
  private current: number | null = null;
  /** The library's duration; the element's is a bitrate guess for MP3 without a Xing header. */
  private known: number | null = null;
  private attempts = 0;
  /** The format seeks approximately (from the library). */
  approximateSeek = false;
  /** The position follows a seek, or a load that started past 0 (ADR-018). */
  seekedAway = false;
  /** Seeks so far, and when the last one was asked for (performance.now()). */
  seeks = 0;
  seekedAt = 0;
  /** Handoff attempts since the last seek that found no match they could trust (ADR-591). */
  misses = 0;

  constructor(ctx: AudioContext, into: AudioNode) {
    // Without this (and CORS on nusic-media) Web Audio hears silence.
    this.element.crossOrigin = 'anonymous';
    this.element.preload = 'auto';
    ({ trackGain: this.trackGain, fade: this.fade } = stages(ctx, into));
    ctx.createMediaElementSource(this.element).connect(this.trackGain);
  }

  get trackId(): number | null {
    return this.current;
  }

  get playing(): boolean {
    return !this.element.paused;
  }

  get position(): number {
    return this.element.currentTime;
  }

  get approximate(): boolean {
    return this.approximateSeek && this.seekedAway;
  }

  /** Seconds: the library's when known (ADR-018), else the element's; 0 until known. */
  get duration(): number {
    if (this.known !== null) return this.known;
    const d = this.element.duration;
    return Number.isFinite(d) ? d : 0;
  }

  /** Loads a track (or seeks, if it is already loaded) without changing play state. */
  load(
    trackId: number,
    opts: { startAt?: number; durationMs?: number | null; approximateSeek?: boolean } = {},
  ): void {
    const same = trackId === this.current;
    this.current = trackId;
    this.known = opts.durationMs ? opts.durationMs / 1000 : null;
    this.approximateSeek = opts.approximateSeek ?? false;
    this.seekedAway = (opts.startAt ?? 0) > 0;
    this.seeks += 1;
    this.seekedAt = performance.now();
    this.misses = 0;
    if (!same) this.element.src = trackUrl(trackId);
    // The same track again: an element whose load failed (or never got metadata) loads again,
    // since the file may be back (a drive reconnected).
    else if (this.element.error || this.element.readyState === HTMLMediaElement.HAVE_NOTHING)
      this.reload();
    // Before metadata arrives this sets the default playback start position.
    this.element.currentTime = opts.startAt ?? 0;
  }

  unload(): void {
    this.current = null;
    this.known = null;
    this.element.pause();
    this.element.removeAttribute('src');
    this.element.load();
  }

  /** Rejects like HTMLMediaElement.play(). An element whose load failed loads again first. */
  play(): Promise<void> {
    if (this.current === null) return Promise.resolve();
    if (this.element.error) {
      const at = this.element.currentTime;
      this.reload();
      this.element.currentTime = at;
    }
    return this.element.play();
  }

  /**
   * Loads the current track again under a new URL: for the same URL Chromium's media stack
   * replays the failed load without asking main. The protocol ignores the query.
   */
  private reload(): void {
    this.attempts += 1;
    this.element.src = `${trackUrl(this.current ?? 0)}?attempt=${String(this.attempts)}`;
  }

  pause(): void {
    this.element.pause();
  }

  seek(seconds: number): void {
    if (this.current === null) return;
    const end = this.duration || Number.MAX_SAFE_INTEGER;
    const to = Math.min(Math.max(0, seconds), end);
    this.seekedAway = to > 0;
    this.seeks += 1;
    this.seekedAt = performance.now();
    this.misses = 0;
    this.element.currentTime = to;
  }

  onEnded(cb: () => void): void {
    this.element.addEventListener('ended', cb);
  }
}

/**
 * BufferDeck: a decoded AudioBuffer through AudioBufferSourceNodes, sample-accurate on the audio
 * clock (ADR-008). Built from a buffer the transport decoded under the memory cap.
 */
export class BufferDeck implements Deck {
  readonly kind = 'buffer';
  readonly trackGain: GainNode;
  readonly fade: GainNode;
  readonly approximate = false;
  private src: AudioBufferSourceNode | null = null;
  /** Context time at which `from` plays. */
  private t0 = 0;
  private from = 0;
  private ended: (() => void)[] = [];

  constructor(
    private readonly ctx: BaseAudioContext,
    into: AudioNode,
    readonly trackId: number,
    readonly buffer: AudioBuffer,
    /** The library's duration, reported like the element deck's (ADR-018); null: the buffer's. */
    private readonly known: number | null = null,
  ) {
    ({ trackGain: this.trackGain, fade: this.fade } = stages(ctx, into));
  }

  get playing(): boolean {
    return this.src !== null;
  }

  get duration(): number {
    return this.known ?? this.buffer.duration;
  }

  get position(): number {
    if (!this.src) return this.from;
    return Math.min(this.buffer.duration, this.from + Math.max(0, this.ctx.currentTime - this.t0));
  }

  /** Context time at which the buffer runs out, while playing. */
  get endsAt(): number {
    return this.t0 + (this.buffer.duration - this.from);
  }

  /**
   * Starts at context time `when` from `offset` seconds into the track. By default on a frame a
   * little ahead: a start already rendered past would begin late, and a join queued on `endsAt`
   * would overlap by that much (ADR-008).
   */
  play(when = this.soon(), offset = this.from): Promise<void> {
    this.stopSource();
    const src = new AudioBufferSourceNode(this.ctx, { buffer: this.buffer });
    src.connect(this.trackGain);
    src.onended = () => {
      if (this.src !== src) return; // stopped, not finished
      this.src = null;
      this.from = this.buffer.duration;
      for (const cb of this.ended) cb();
    };
    this.from = Math.min(Math.max(0, offset), this.buffer.duration);
    this.t0 = when;
    src.start(when, this.from);
    this.src = src;
    return Promise.resolve();
  }

  pause(): void {
    const at = this.position;
    this.stopSource();
    this.from = at;
  }

  /** A seek restarts the source at the new offset (ADR-008). */
  seek(seconds: number): void {
    const to = Math.min(Math.max(0, seconds), this.buffer.duration);
    if (this.src) void this.play(undefined, to);
    else this.from = to;
  }

  onEnded(cb: () => void): void {
    this.ended.push(cb);
  }

  /** The first frame after the audio already rendered: the device buffer plus a margin. */
  private soon(): number {
    const base = 'baseLatency' in this.ctx ? (this.ctx as AudioContext).baseLatency : 0;
    const sr = this.ctx.sampleRate;
    return Math.ceil((this.ctx.currentTime + 0.03 + base) * sr) / sr;
  }

  /** Stops and disconnects; the transport drops its buffer. */
  dispose(): void {
    this.stopSource();
    this.ended = [];
    this.fade.disconnect();
  }

  private stopSource(): void {
    const s = this.src;
    this.src = null;
    s?.stop();
    s?.disconnect();
  }
}
