// MediaElementDeck (architecture.md §7): an <audio> element through a MediaElementAudioSourceNode.
// Streams and starts fast; its timing is not on the audio clock. The Deck interface and the
// BufferDeck arrive with gapless playback (4.1).
import { SCHEME_MEDIA } from '../shared/constants';

export class MediaElementDeck {
  readonly kind = 'element';
  readonly output: AudioNode;
  readonly element = new Audio();
  private current: number | null = null;
  /** The library's duration; the element's is a bitrate guess for MP3 without a Xing header. */
  private known: number | null = null;
  private attempts = 0;
  /** The format seeks approximately (from the library), and the position follows a seek. */
  private approximateSeek = false;
  private seekedAway = false;

  constructor(ctx: AudioContext) {
    // Without this (and CORS on nusic-media) Web Audio hears silence.
    this.element.crossOrigin = 'anonymous';
    this.element.preload = 'auto';
    this.output = ctx.createMediaElementSource(this.element);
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

  /** The position may be off by the format's seek error (ADR-018), so it is shown as such. */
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
    if (!same) this.element.src = `${SCHEME_MEDIA}://track/${String(trackId)}`;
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
    this.element.src = `${SCHEME_MEDIA}://track/${String(this.current)}?attempt=${String(this.attempts)}`;
  }

  pause(): void {
    this.element.pause();
  }

  seek(seconds: number): void {
    if (this.current === null) return;
    const end = this.duration || Number.MAX_SAFE_INTEGER;
    const to = Math.min(Math.max(0, seconds), end);
    this.seekedAway = to > 0;
    this.element.currentTime = to;
  }

  onEnded(cb: () => void): void {
    this.element.addEventListener('ended', cb);
  }
}
