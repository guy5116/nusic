// Engine v2 (phase-4 §4.1, ADR-008, ADR-220–223): plays the current track on a deck and joins it
// to the next one by itself. Main says what plays now and what follows (`Next`); the transport
// reports when it advanced.
//
// - A play always starts on a MediaElementDeck. In a gapless run that fits the memory cap, the
//   current and then the next track are decoded behind it, and the element hands off to a
//   BufferDeck mid-track, aligned by cross-correlation on the tap. From then on each join is
//   buffer → buffer, `next.start(prevEnd)` on the audio clock.
// - Crossfades and cuts start the next track on the spare element, which was preloaded.
// - A gapless join that cannot be exact (no handoff, over the cap) is a short crossfade.
// - A speed other than 1× plays on an element (pitch kept) and turns gapless off until 1× again
//   (phase-4 §4.4). An A–B loop holds the current track between its two points.
import type { Next, PlayItem } from '../shared/player';
import { decodedBytes, equalPower, locate, monoSlice, rms } from './align';
import { BufferDeck, MediaElementDeck, trackUrl, type Deck } from './deck';
import type { Tap } from './graph';

/** The crossfade a gapless join falls back to (ADR-223). */
const FALLBACK_SECONDS = 0.3;
/** Frames captured for the handoff (ADR-008). */
const CAPTURE = 2048;
/** The element ramps out and the buffer in over this, at the handoff. */
const HANDOFF_RAMP = 0.01;
/** The handoff gives up this long before the end; the join then falls back. */
const HANDOFF_DEADLINE = 2;
/** Capture waits this long after a seek: the first MP3 frame after one decodes to silence. */
const AFTER_SEEK_MS = 250;
/** Search window around the element's position: ±20 ms (ADR-008), widened after a seek. */
const WINDOW = 0.02;
const WINDOW_MAX = 3;
const MIN_PEAK = 0.9;
/**
 * A match must also be unique (ADR-591): no lag more than APART seconds from it may score within
 * UNIQUE of its peak, or a repeated bar could be the one found. Within ±20 ms nothing is that far.
 */
const APART = 0.05;
const UNIQUE = 0.02;
/** A capture quieter than this (RMS, about −60 dBFS) has nothing to align on. */
const SILENCE_RMS = 1e-3;
/**
 * Attempts per seek that may miss on audible audio before the handoff stops until the next seek
 * (ADR-591): a seek error wider than the window doesn't heal (ADR-018), and each wide attempt
 * costs up to 0.6 G multiply-adds.
 */
const MAX_MISSES = 2;
/**
 * The most a second of audio takes in a file of each type, in bytes (ADR-590): MP3 at 384 kbit/s
 * (320 and a margin), other lossy formats at 1 Mbit/s, lossless ones (and M4A, which may hold
 * ALAC) at 8 channels × 32 bits × 192 kHz. A file whose audio is larger than its length allows,
 * plus TAG_SLACK, has a stale or crafted header and could decode to gigabytes; it isn't decoded.
 * An MP3's ID3v2 tag (cover art) doesn't count; other formats' tags do.
 */
function maxBytesPerSecond(type: string): number {
  if (type.startsWith('audio/mpeg')) return 48_000;
  return /flac|wav|mp4|octet-stream/.test(type) ? 6_144_000 : 128_000;
}
const TAG_SLACK = 256_000;
/** Before reading the body, the size is held against the allowance plus this much cover art. */
const COVER_MAX = 16_000_000;
/**
 * Tracks being decoded, in the origin's storage: one still listed when the engine starts again
 * took the last engine down with it, and is not decoded again (ADR-590).
 */
const DECODING_KEY = 'engine.decoding';
/** Time constant of a gain change on the playing track (a normalization setting). */
const GAIN_RAMP = 0.05;

export interface TransportHooks {
  /** A discrete change: play, pause, seek, load, duration. */
  changed: () => void;
  /** Audio is flowing for the current track. */
  started: () => void;
  /** The transport joined into `next`; `item` is now that track. */
  advanced: () => void;
  /** The current track ended and nothing follows. */
  ended: () => void;
  /** The current track is unplayable. */
  failed: () => void;
}

/** What tests read back (debug builds only expose it). */
export interface TransportLog {
  /** Element → buffer handoffs: audio-clock frame, buffer frame, correlation. */
  handoffs: { frame: number; offset: number; peak: number }[];
  /** Joins: when (context seconds), how long the fade, and the kind. */
  joins: { at: number; fade: number; kind: Next['join'] | 'fallback'; trackId: number }[];
  peakBytes: number;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** An A–B loop shorter than this is not set. */
const LOOP_MIN = 0.05;
const LOOP_MIN_WAIT_MS = 10;

/** Schedules `next` to start the frame `prev` runs out: a gapless join (ADR-008). */
export function queueAfter(prev: BufferDeck, next: BufferDeck): number {
  const at = prev.endsAt;
  void next.play(at, 0);
  return at;
}

export class Transport {
  readonly elements: [MediaElementDeck, MediaElementDeck];
  cur: Deck;
  item: PlayItem | null = null;
  private next: Next | null = null;
  /** The spare element, preloaded with `next`. */
  private spare: MediaElementDeck | null = null;
  /** `next` on a BufferDeck, scheduled to start when `cur` runs out. */
  private queued: BufferDeck | null = null;
  /** Context time at which `queued` starts. */
  private queuedAt = 0;
  /** The deck fading out (a crossfade or the handoff ramp). */
  private fading: Deck | null = null;
  private fadeTimer: ReturnType<typeof setTimeout> | undefined;
  private joinTimer: ReturnType<typeof setTimeout> | undefined;
  private loopTimer: ReturnType<typeof setTimeout> | undefined;
  /** Playback speed (phase-4 §4.4): pitch kept, on the element deck only. */
  rate = 1;
  /** The A–B loop on the current track, in seconds; B null until set. */
  loop: { a: number; b: number | null } | null = null;
  /** Bumped by every load: async work from an older one stops. */
  private gen = 0;
  /** The `gen` whose handoff is running, or -1: one handoff per load. */
  private handing = -1;
  private readonly buffers = new Map<number, AudioBuffer>();
  private readonly decoding = new Map<number, Promise<AudioBuffer | null>>();
  /**
   * Decoded sizes in bytes as they turned out, which budgets use from then on; Infinity for a file
   * refused before decoding, or one in flight when the engine went down (ADR-590).
   */
  private readonly sizes = new Map<number, number>();
  private readonly inDecode = new Set<number>();
  capMb = 300;
  tap: Tap | null = null;
  readonly log: TransportLog = { handoffs: [], joins: [], peakBytes: 0 };
  private readonly curve = equalPower();

  constructor(
    private readonly ctx: AudioContext,
    private readonly into: AudioNode,
    private readonly hooks: TransportHooks,
  ) {
    this.elements = [new MediaElementDeck(ctx, into), new MediaElementDeck(ctx, into)];
    this.cur = this.elements[0];
    for (const id of crashed()) this.sizes.set(id, Infinity);
    for (const el of this.elements) {
      const on = (type: string, fn: () => void): void => {
        el.element.addEventListener(type, () => {
          if (this.cur === el) fn();
        });
      };
      for (const type of ['play', 'pause', 'seeked', 'durationchange']) on(type, hooks.changed);
      // `play` fires as soon as play() is called, even for a file that will fail to load;
      // `playing` only once media data flows.
      on('playing', hooks.started);
      // The element's clock drifts from the timer's; re-aim the join as it plays.
      on('timeupdate', () => {
        this.arm();
      });
      on('ended', () => {
        this.join(true);
      });
      // MEDIA_ERR_SRC_NOT_SUPPORTED covers formats Chromium cannot decode (4.4 adds a fallback).
      on('error', hooks.failed);
    }
  }

  get playing(): boolean {
    return this.cur.playing;
  }

  /** Decoded buffers held, in bytes (ADR-008: current + next, under the cap). */
  get bytes(): number {
    let sum = 0;
    for (const b of this.buffers.values()) sum += b.length * b.numberOfChannels * 4;
    return sum;
  }

  get held(): number[] {
    return [...this.buffers.keys()];
  }

  /**
   * Main's `player.load`: this track at `startAt`, then `next`. `fresh` loads the element even
   * for the track already current (a BufferDeck going back to an element).
   */
  load(
    item: PlayItem | null,
    startAt: number,
    play: boolean,
    next: Next | null,
    fresh = false,
  ): void {
    const el = this.elements[0];
    if (!fresh) this.loop = null;
    if (item && !fresh && !this.fading && item.trackId === this.cur.trackId) {
      // The same track: seek, or load again after a failure (MediaElementDeck.load), at the
      // gain main sends now (the analyzer may have measured it meanwhile).
      if (this.cur instanceof MediaElementDeck) this.cur.load(item.trackId, opts(item, startAt));
      else this.cur.seek(startAt);
      this.setGain(item.gainDb);
    } else {
      this.reset();
      this.cur = el;
      if (item) {
        el.load(item.trackId, opts(item, startAt));
        this.level(el, item);
      } else el.unload();
    }
    this.item = item;
    this.setNext(next, true);
    if (play) void this.play();
    else this.pause();
  }

  /**
   * Playback speed (phase-4 §4.4). A BufferDeck can't change speed and keep the pitch, so a
   * track on one goes back to an element at the same position; gapless waits for 1× again,
   * when a run decodes and hands off as usual.
   */
  setRate(rate: number): void {
    if (rate === this.rate) return;
    this.rate = rate;
    for (const { element } of this.elements) {
      // The default survives the next load; preservesPitch is on by default and stays on.
      element.defaultPlaybackRate = rate;
      element.playbackRate = rate;
      element.preservesPitch = true;
    }
    const d = this.cur;
    if (rate !== 1 && d instanceof BufferDeck && this.item)
      this.load(this.item, d.position, d.playing, this.next, true);
    else this.prepare();
    this.hooks.changed();
  }

  /**
   * A–B loop (phase-4 §4.4): the first call sets A, the second sets B and goes back to A, the
   * third clears it. While set, the track plays from A to B over and over, wherever it is sought.
   */
  abLoop(): void {
    const at = this.cur.position;
    const l = this.loop;
    if (this.cur.trackId === null) this.loop = null;
    else if (!l) this.loop = { a: at, b: null };
    else if (l.b === null && Math.abs(at - l.a) >= LOOP_MIN) {
      this.loop = { a: Math.min(l.a, at), b: Math.max(l.a, at) };
      this.seek(this.loop.a);
    } else if (l.b !== null) this.loop = null;
    // Nothing follows while it loops (`arm`, `enqueue`), and again once it's off.
    this.unqueue();
    this.prepare();
    this.hooks.changed();
  }

  /** 1×: only then does a run decode and hand off (a method, so an await can't narrow it). */
  private atUnity(): boolean {
    return this.rate === 1;
  }

  /** B is set: nothing follows, and B goes back to A. */
  private get looping(): boolean {
    const b = this.loop?.b;
    return b !== undefined && b !== null;
  }

  /** Main's `player.next`, or the `next` of a load. */
  setNext(next: Next | null, force = false): void {
    if (!force && JSON.stringify(next) === JSON.stringify(this.next)) return;
    if (!force && next && this.next && sameButGain(next, this.next)) {
      // Only its gain changed: the prepared decks take it; nothing is prepared again.
      this.next = next;
      for (const d of [this.spare, this.queued]) if (d) this.level(d, next.item);
      return;
    }
    this.next = next;
    this.dropSpare();
    this.unqueue();
    this.prune();
    this.prepare();
  }

  async play(): Promise<void> {
    if (this.ctx.state !== 'running') await this.ctx.resume();
    const deck = this.cur;
    // Already playing (an OS Play while playing): a BufferDeck would restart where it began.
    if (deck.playing) return;
    try {
      await deck.play();
    } catch (e) {
      // A newer load aborting this play() is expected; a failed load has already fired `error`.
      const el = deck instanceof MediaElementDeck ? deck.element : null;
      if ((e instanceof DOMException && e.name === 'AbortError') || el?.error) return;
      this.hooks.failed();
      return;
    }
    if (deck instanceof BufferDeck) this.hooks.changed();
    this.prepare();
  }

  pause(): void {
    this.settle();
    this.cur.pause();
    this.unqueue();
    clearTimeout(this.joinTimer);
    clearTimeout(this.loopTimer);
    if (this.cur instanceof BufferDeck) this.hooks.changed();
  }

  seek(seconds: number): void {
    this.settle();
    this.cur.seek(seconds);
    this.unqueue();
    this.prepare();
    if (this.cur instanceof BufferDeck) this.hooks.changed();
  }

  /** Stops everything; decoded buffers for the new track survive `prune`. */
  private reset(): void {
    clearTimeout(this.joinTimer);
    clearTimeout(this.loopTimer);
    this.settle(); // prepares the old next: the gen bump below stops that work
    this.gen += 1;
    this.unqueue();
    this.dropSpare();
    this.release(this.cur);
    this.elements[0].pause();
    this.elements[1].unload();
  }

  /**
   * The deck's per-track gain stage (ADR-222): the item's normalization gain (4.2, ADR-237), so
   * an outgoing and an incoming track keep their own levels through a crossfade or a join.
   */
  private level(deck: Deck, item: PlayItem): void {
    deck.trackGain.gain.value = dbGain(item.gainDb);
  }

  /** The playing track's gain changed (a normalization setting): ramped, as a volume change. */
  setGain(gainDb: number): void {
    if (!this.item || this.item.gainDb === gainDb) return;
    this.item = { ...this.item, gainDb };
    const g = this.cur.trackGain.gain;
    g.cancelScheduledValues(0);
    g.setTargetAtTime(dbGain(gainDb), this.ctx.currentTime, GAIN_RAMP);
  }

  /**
   * Readies the join into `next`: preload the spare element, decode for a gapless run, hand off,
   * queue the next buffer, and aim the timer. Safe to call again after any change.
   */
  private prepare(): void {
    const n = this.next;
    if (!n || this.fading) {
      this.arm();
      return;
    }
    if (!this.spare) {
      const el = this.elements.find((e) => e !== this.cur) ?? null;
      if (el) {
        el.load(n.item.trackId, opts(n.item, n.inAt));
        el.fade.gain.value = 0;
        this.level(el, n.item);
      }
      this.spare = el;
    }
    // Only while playing: a paused (or just restored) queue holds no buffers; play() prepares.
    // Not at another speed: gapless is off until 1× again.
    if (n.join === 'gapless' && this.cur.playing && this.atUnity()) void this.decodeRun(this.gen);
    this.arm();
  }

  /**
   * Decodes the current track, then the next, when both fit the cap; then hands off or queues.
   * Budgeted before decoding as duration × context rate × stereo × 4 bytes (ADR-008), and again
   * after each decode with what it really holds, channels × frames (ADR-590): over the cap, the
   * buffer goes, the element plays on, and the join falls back (ADR-223).
   */
  private async decodeRun(gen: number): Promise<void> {
    const n = this.next;
    const cur = this.cur;
    const item = this.item;
    if (!n || !item || cur.trackId !== item.trackId || this.capMb <= 0) return;
    const fits = (): boolean =>
      (cur instanceof BufferDeck ? bytesOf(cur.buffer) : this.size(item)) + this.size(n.item) <=
      this.capMb * 1e6;
    if (!fits()) return;
    if (cur instanceof MediaElementDeck) {
      const buffer = await this.decode(item);
      if (gen !== this.gen || !buffer) return;
      if (!fits()) {
        this.buffers.delete(item.trackId);
        return;
      }
      if (this.handing !== gen && this.cur === cur && cur.playing)
        void this.handoff(gen, cur, buffer);
    }
    // A newer next has its own run; decoding this one would hold a third buffer.
    if (this.next !== n) return;
    const buffer = await this.decode(n.item);
    if (gen !== this.gen || !buffer || this.next !== n) return;
    if (!fits()) {
      this.buffers.delete(n.item.trackId);
      return;
    }
    this.enqueue();
  }

  /** A track's decoded size: as it turned out, else budgeted from the library's duration. */
  private size(item: PlayItem): number {
    const known = this.sizes.get(item.trackId);
    if (known !== undefined) return known;
    return item.durationMs ? decodedBytes(item.durationMs / 1000, this.ctx.sampleRate) : Infinity;
  }

  // ponytail: a pruned decode still finishes and allocates before it is dropped, so skipping fast
  // through a run can briefly exceed the cap; one decode in flight at a time if that matters.
  private decode(item: PlayItem): Promise<AudioBuffer | null> {
    const trackId = item.trackId;
    const held = this.buffers.get(trackId);
    if (held) return Promise.resolve(held);
    let p = this.decoding.get(trackId);
    if (!p) {
      p = this.fetchDecode(item).then(
        (buffer) => {
          if (buffer) this.sizes.set(trackId, bytesOf(buffer));
          if (this.decoding.get(trackId) !== p) return null; // pruned meanwhile
          this.decoding.delete(trackId);
          if (!buffer) return null;
          this.buffers.set(trackId, buffer);
          this.log.peakBytes = Math.max(this.log.peakBytes, this.bytes);
          return buffer;
        },
        () => {
          this.decoding.delete(trackId);
          return null;
        },
      );
      this.decoding.set(trackId, p);
    }
    return p;
  }

  /**
   * Fetches and decodes a track; null for a file larger than its length allows (ADR-590), which
   * is remembered so no budget lets it through again. decodeAudioData decodes to the end whatever
   * the header says, so this is the only check before the memory is spent.
   */
  private async fetchDecode(item: PlayItem): Promise<AudioBuffer | null> {
    const id = item.trackId;
    const r = await fetch(trackUrl(id));
    if (!r.ok) throw new Error(String(r.status));
    const allowed =
      ((item.durationMs ?? 0) / 1000) * maxBytesPerSecond(r.headers.get('content-type') ?? '') +
      TAG_SLACK;
    if (Number(r.headers.get('content-length')) > allowed + COVER_MAX) {
      void r.body?.cancel().catch(() => undefined);
      this.sizes.set(id, Infinity);
      return null;
    }
    this.markDecoding(id, true);
    try {
      const bytes = await r.arrayBuffer();
      if (bytes.byteLength - id3Size(bytes) > allowed) {
        this.sizes.set(id, Infinity);
        return null;
      }
      return await this.ctx.decodeAudioData(bytes);
    } finally {
      this.markDecoding(id, false);
    }
  }

  private markDecoding(id: number, on: boolean): void {
    if (on) this.inDecode.add(id);
    else this.inDecode.delete(id);
    try {
      localStorage.setItem(DECODING_KEY, JSON.stringify([...this.inDecode]));
    } catch {
      // No storage (unit tests): the guard is off.
    }
  }

  /** Holds only the current and the next track (ADR-008), and one still fading out. */
  private prune(): void {
    const keep = new Set([this.cur.trackId, this.next?.item.trackId, this.fading?.trackId]);
    for (const id of this.buffers.keys()) if (!keep.has(id)) this.buffers.delete(id);
    for (const id of this.decoding.keys()) if (!keep.has(id)) this.decoding.delete(id);
  }

  /**
   * Element → buffer, mid-track (ADR-008): capture 2048 frames of the mix on the tap, find them
   * in the decoded track by normalized cross-correlation, then start the buffer at T at the
   * matching offset and ramp the element out and the buffer in over 10 ms.
   */
  private async handoff(gen: number, el: MediaElementDeck, buffer: AudioBuffer): Promise<void> {
    this.handing = gen;
    try {
      const sr = this.ctx.sampleRate;
      const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
        buffer.getChannelData(c),
      );
      while (gen === this.gen && this.cur === el) {
        if (el.position > el.duration - HANDOFF_DEADLINE || !this.atUnity()) return;
        if (el.misses >= MAX_MISSES) return;
        const w = searchWindow(el, buffer);
        if (w === null) return; // unbounded after a seek: skip (ADR-018)
        // Paused: play() prepares again, which restarts the handoff.
        if (!el.playing) return;
        const settled = performance.now() - el.seekedAt > AFTER_SEEK_MS;
        if (!this.tap || el.element.seeking || this.fading || !settled) {
          await sleep(100);
          continue;
        }
        const seeks = el.seeks;
        const cap = await this.tap.capture(CAPTURE);
        if (rms(cap.data) < SILENCE_RMS) {
          await sleep(250); // silence: a later window, without correlating
          continue;
        }
        // Where the element was at the capture's first frame, by its own clock.
        const est = el.position - (this.ctx.currentTime - cap.start / sr);
        const span = Math.round(w * sr);
        const base = Math.round(est * sr) - span;
        const hay = monoSlice(channels, base, base + 2 * span + CAPTURE);
        const apart = Math.round(APART * sr);
        const { lag, peak, second } = await locate(cap.data, hay, 0, 2 * span, undefined, apart);
        // The speed may have changed while capturing: the match would be wrong.
        const moved = el.seeks !== seeks || !el.playing || this.fading || !this.atUnity();
        if (gen !== this.gen || this.cur !== el || moved) continue;
        if (peak < MIN_PEAK || second > peak - UNIQUE) {
          // A glitch, a seek error wider than the window, or music that repeats: a later window.
          // After a seek the error doesn't heal (ADR-018), so MAX_MISSES there; then the element
          // plays on (ADR-591). Before any seek a miss is a tap glitch, cheap to retry.
          if (el.seekedAway) el.misses += 1;
          await sleep(250);
          continue;
        }
        const at = Math.max(0, base) + lag; // buffer frame heard at cap.start
        const frame = Math.ceil((this.ctx.currentTime + 0.1) * sr);
        const when = frame / sr;
        const offset = at + (frame - cap.start);
        const deck = new BufferDeck(this.ctx, this.into, el.trackId ?? 0, buffer, known(this.item));
        this.watch(deck);
        if (this.item) this.level(deck, this.item);
        ramp(deck.fade.gain, 0, 1, when, HANDOFF_RAMP);
        ramp(el.fade.gain, 1, 0, when, HANDOFF_RAMP);
        void deck.play(when, offset / sr);
        this.log.handoffs.push({ frame, offset, peak });
        this.cur = deck;
        this.fadeOut(el, when + HANDOFF_RAMP - this.ctx.currentTime);
        this.hooks.changed();
        return;
      }
    } finally {
      if (this.handing === gen) this.handing = -1;
    }
  }

  /** A BufferDeck that becomes current advances or ends with its track. */
  private watch(deck: BufferDeck): void {
    deck.onEnded(() => {
      if (this.cur === deck) this.join(true);
    });
  }

  /** Queues `next` on a BufferDeck at the frame the current buffer runs out. */
  private enqueue(): void {
    const n = this.next;
    const cur = this.cur;
    const buffer = n && this.buffers.get(n.item.trackId);
    if (this.queued || !n || !buffer || !(cur instanceof BufferDeck) || !cur.playing) return;
    if (this.fading || this.looping) return;
    const deck = new BufferDeck(this.ctx, this.into, n.item.trackId, buffer, known(n.item));
    this.level(deck, n.item);
    this.watch(deck);
    this.queued = deck;
    this.queuedAt = queueAfter(cur, deck);
    clearTimeout(this.joinTimer);
  }

  private unqueue(): void {
    this.queued?.dispose();
    this.queued = null;
  }

  private dropSpare(): void {
    if (this.spare && this.spare !== this.cur) this.spare.unload();
    this.spare = null;
  }

  /**
   * Aims the timers: the loop's return to A, else the join, at the fade's start before `outAt`
   * or the end. Their delays are in media seconds, so they divide by the speed.
   */
  private arm(): void {
    clearTimeout(this.joinTimer);
    clearTimeout(this.loopTimer);
    const n = this.next;
    const d = this.cur;
    const l = this.loop;
    if (l?.b != null) {
      const b = l.b;
      // At least a few ms, so a seek the deck hasn't taken yet can't spin.
      if (d.playing)
        this.loopTimer = setTimeout(
          () => {
            if (this.loop === l) this.seek(l.a);
          },
          Math.max(LOOP_MIN_WAIT_MS, ((b - d.position) * 1000) / this.rate),
        );
      return;
    }
    if (!n || this.queued || this.fading || !d.playing) return;
    const end = n.outAt ?? d.duration;
    const len = this.fadeLength(n, end);
    // A cut at the real end waits for the deck's own `ended`.
    if (len === 0 && n.outAt === null) return;
    if (end <= 0) return;
    this.joinTimer = setTimeout(
      () => {
        this.join(false);
      },
      Math.max(0, ((end - len - d.position) * 1000) / this.rate),
    );
  }

  private fadeLength(n: Next, end: number): number {
    const want = n.join === 'crossfade' ? n.fade : n.join === 'gapless' ? FALLBACK_SECONDS : 0;
    const nextLength = (n.item.durationMs ?? Infinity) / 1000 - n.inAt;
    return Math.max(0, Math.min(want, end / 2, nextLength / 2));
  }

  /**
   * Joins into `next`: the queued buffer if the current one `ended` into it, else the spare
   * element, crossfading equal-power over the fade length (a cut at 0).
   */
  private join(ended: boolean): void {
    clearTimeout(this.joinTimer);
    const n = this.next;
    const from = this.cur;
    if (!n) {
      if (ended) this.hooks.ended();
      return;
    }
    if (ended && this.queued) {
      this.log.joins.push({ at: this.queuedAt, fade: 0, kind: 'gapless', trackId: n.item.trackId });
      this.release(from);
      this.dropSpare(); // preloaded with the track the buffer now plays
      this.advance(this.queued);
      return;
    }
    const to = this.spare;
    if (!to || this.fading) {
      // Nothing ready to join into: main moves on instead.
      if (ended) this.hooks.ended();
      return;
    }
    const end = n.outAt ?? from.duration;
    const len = ended ? 0 : Math.min(this.fadeLength(n, end), Math.max(0, end - from.position));
    const now = this.ctx.currentTime;
    const kind = n.join === 'gapless' ? 'fallback' : n.join;
    this.log.joins.push({ at: now, fade: len, kind, trackId: n.item.trackId });
    this.unqueue();
    void to.play();
    if (len > 0.005) {
      // `len` is media time; at another speed the fade takes len / rate on the audio clock.
      const secs = len / this.rate;
      const g = to.fade.gain;
      g.cancelScheduledValues(0);
      g.setValueCurveAtTime(this.curve.in, now, secs);
      from.fade.gain.cancelScheduledValues(0);
      from.fade.gain.setValueCurveAtTime(this.curve.out, now, secs);
      this.fadeOut(from, secs);
    } else {
      to.fade.gain.cancelScheduledValues(0);
      to.fade.gain.value = 1;
    }
    this.advance(to);
    // A cut releases after advancing: release() leaves the current deck's element loaded.
    if (len <= 0.005) this.release(from);
  }

  private advance(to: Deck): void {
    const n = this.next;
    if (!n) return;
    this.loop = null;
    this.cur = to;
    this.item = n.item;
    this.next = null;
    this.spare = null;
    this.queued = null;
    this.prune();
    this.hooks.advanced();
    if (to instanceof BufferDeck) this.hooks.started();
  }

  /** `deck` keeps sounding for `seconds` (its fade), then stops. */
  private fadeOut(deck: Deck, seconds: number): void {
    this.fading = deck;
    clearTimeout(this.fadeTimer);
    this.fadeTimer = setTimeout(
      () => {
        this.settle();
      },
      Math.max(0, seconds * 1000) + 50,
    );
  }

  /** Ends a fade at once: the outgoing deck stops, the current one is at full level. */
  private settle(): void {
    const f = this.fading;
    if (!f) return;
    this.fading = null;
    clearTimeout(this.fadeTimer);
    this.release(f);
    const g = this.cur.fade.gain;
    g.cancelScheduledValues(0);
    g.value = 1;
    this.prune();
    this.prepare();
  }

  /** Stops a deck that no longer sounds; `prune` then drops its buffer with its track. */
  private release(deck: Deck): void {
    if (deck instanceof BufferDeck) deck.dispose();
    else if (deck instanceof MediaElementDeck && deck !== this.cur) deck.unload();
    const g = deck.fade.gain;
    g.cancelScheduledValues(0);
    g.value = 1;
  }
}

function opts(
  item: PlayItem,
  startAt: number,
): { startAt: number; durationMs: number | null; approximateSeek: boolean } {
  return { startAt, durationMs: item.durationMs, approximateSeek: item.approximateSeek };
}

const dbGain = (db: number): number => 10 ** (db / 20);

/** Two `Next`s that differ at most in the item's gain. */
const sameButGain = (a: Next, b: Next): boolean =>
  JSON.stringify({ ...a, item: { ...a.item, gainDb: 0 } }) ===
  JSON.stringify({ ...b, item: { ...b.item, gainDb: 0 } });

/** The library's duration in seconds, which every deck reports (ADR-018). */
const known = (item: PlayItem | null): number | null =>
  item?.durationMs ? item.durationMs / 1000 : null;

function bytesOf(b: AudioBuffer): number {
  return b.length * b.numberOfChannels * 4;
}

/** Bytes of an ID3v2 tag at the start of a file (its header and footer included); 0 for none. */
export function id3Size(bytes: ArrayBuffer): number {
  const b = new Uint8Array(bytes, 0, Math.min(10, bytes.byteLength));
  if (b.length < 10 || b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return 0;
  // A syncsafe size: 7 bits a byte.
  const size = (b[6] ?? 0) * 2 ** 21 + (b[7] ?? 0) * 2 ** 14 + (b[8] ?? 0) * 2 ** 7 + (b[9] ?? 0);
  const footer = ((b[5] ?? 0) & 0x10) !== 0 ? 10 : 0;
  return Math.min(bytes.byteLength, 10 + size + footer);
}

/** Tracks a crashed engine was decoding (ADR-590); read once, at start, and cleared. */
function crashed(): number[] {
  try {
    const ids: unknown = JSON.parse(localStorage.getItem(DECODING_KEY) ?? '[]');
    localStorage.removeItem(DECODING_KEY);
    return Array.isArray(ids) ? ids.filter((id): id is number => Number.isInteger(id)) : [];
  } catch {
    return [];
  }
}

function ramp(p: AudioParam, from: number, to: number, at: number, seconds: number): void {
  p.cancelScheduledValues(0);
  p.setValueAtTime(from, at);
  p.linearRampToValueAtTime(to, at + seconds);
}

/**
 * The handoff's search window in seconds (ADR-018): ±20 ms before any seek or for Exact formats;
 * after a seek on an approximate format, widened by its class bound (about 1% of the duration
 * for VBR MP3, 0.5 s for Vorbis); null (skip) after a seek on an MP3 without a Xing header,
 * whose element duration is a bitrate guess.
 */
export function searchWindow(el: MediaElementDeck, buffer: AudioBuffer): number | null {
  if (!el.seekedAway || !el.approximateSeek) return WINDOW;
  const guess = el.element.duration;
  if (
    !Number.isFinite(guess) ||
    Math.abs(guess - buffer.duration) > Math.max(1, 0.02 * buffer.duration)
  )
    return null;
  // ponytail: capped at ±3 s (0.6 G multiply-adds); a wider TOC error falls back to a crossfade.
  return Math.min(WINDOW_MAX, WINDOW + Math.max(0.5, 0.01 * buffer.duration));
}
