import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Next, PlayItem } from '../shared/player';
import { locate } from './align';
import type { MediaElementDeck } from './deck';
import { searchWindow, Transport } from './transport';

vi.mock('./align', async (importOriginal) => {
  const m = await importOriginal<typeof import('./align')>();
  return { ...m, locate: vi.fn(m.locate) };
});

const el = (seekedAway: boolean, approximateSeek: boolean, duration: number): MediaElementDeck =>
  ({ seekedAway, approximateSeek, element: { duration } }) as unknown as MediaElementDeck;
const buffer = (duration: number): AudioBuffer => ({ duration }) as AudioBuffer;

describe('the handoff search window (ADR-018, ADR-223)', () => {
  it('is ±20 ms before any seek, and after a seek on an exact format', () => {
    expect(searchWindow(el(false, true, 1008), buffer(180))).toBe(0.02);
    expect(searchWindow(el(true, false, 180), buffer(180))).toBe(0.02);
  });

  it('widens by the class bound after a seek on an approximate format, up to ±3 s', () => {
    expect(searchWindow(el(true, true, 180.5), buffer(180))).toBeCloseTo(1.82);
    expect(searchWindow(el(true, true, 30), buffer(30))).toBeCloseTo(0.52);
    expect(searchWindow(el(true, true, 600), buffer(600))).toBe(3);
  });

  it('skips the handoff after a seek when the element duration is a bitrate guess', () => {
    expect(searchWindow(el(true, true, 1008), buffer(180))).toBeNull();
    expect(searchWindow(el(true, true, NaN), buffer(180))).toBeNull();
  });
});

// The transport against a fake Web Audio and media element: what it decodes, holds and hands off.

class Param {
  value = 1;
  cancelScheduledValues(): void {}
  setTargetAtTime(v: number): void {
    this.value = v;
  }
  setValueAtTime(v: number): void {
    this.value = v;
  }
  linearRampToValueAtTime(v: number): void {
    this.value = v;
  }
  setValueCurveAtTime(): void {}
}
class FakeNode {
  gain = new Param();
  onended: (() => void) | null = null;
  connect<T>(n: T): T {
    return n;
  }
  disconnect(): void {}
  start(): void {}
  stop(): void {}
}
class FakeAudio extends EventTarget {
  src = '';
  currentTime = 0;
  paused = true;
  duration = NaN;
  error = null;
  readyState = 4;
  seeking = false;
  crossOrigin = '';
  preload = '';
  playbackRate = 1;
  defaultPlaybackRate = 1;
  preservesPitch = true;
  play(): Promise<void> {
    this.paused = false;
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
  }
  load(): void {}
  removeAttribute(): void {
    this.src = '';
  }
}

/** A decoded track: its length, channels and (for alignment) its mono samples. */
interface FakeFile {
  seconds: number;
  channels: number;
  samples?: Float32Array;
  /** The file on disk: its size and type, as nusic-media sends them. */
  bytes?: number;
  type?: string;
  /** The file's first bytes (an ID3v2 header); the id follows at byte 12. */
  head?: number[];
}

let files: Record<number, FakeFile> = {};
/** Track ids in the order decodeAudioData got them, and arrayBuffer() calls. */
let decoded: number[] = [];
let read: number[] = [];
let storage: Map<string, string>;
let made: Transport[] = [];

beforeEach(() => {
  files = {};
  decoded = [];
  read = [];
  storage = new Map();
  vi.mocked(locate).mockClear();
  vi.stubGlobal('Audio', FakeAudio);
  vi.stubGlobal('HTMLMediaElement', { HAVE_NOTHING: 0 });
  vi.stubGlobal('AudioBufferSourceNode', FakeNode);
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => storage.get(k) ?? null,
    setItem: (k: string, v: string) => storage.set(k, v),
    removeItem: (k: string) => storage.delete(k),
  });
  vi.stubGlobal('fetch', (url: string) => {
    const id = Number(/track\/(\d+)/.exec(url)?.[1]);
    const f = files[id];
    if (!f) return Promise.resolve({ ok: false, status: 404 });
    return Promise.resolve({
      ok: true,
      headers: new Headers({
        'content-length': String(f.bytes ?? 1000),
        'content-type': f.type ?? 'audio/flac',
      }),
      body: { cancel: () => Promise.resolve() },
      arrayBuffer: () => {
        read.push(id);
        // The file's bytes: the track id first, then an ID3v2 tag if it has one.
        const body = new Uint8Array(f.bytes ?? 1000);
        body.set(f.head ?? []);
        new DataView(body.buffer).setUint32(f.head ? 12 : 0, id, true);
        return Promise.resolve(body.buffer);
      },
    });
  });
});
afterEach(() => {
  // Ends any handoff still waiting.
  for (const t of made) t.load(null, 0, false, null);
  made = [];
  vi.unstubAllGlobals();
});

function setup(sampleRate = 48_000): { t: Transport; during: string[] } {
  const during: string[] = [];
  const ctx = {
    state: 'running',
    currentTime: 0,
    sampleRate,
    baseLatency: 0,
    createGain: () => new FakeNode(),
    createMediaElementSource: () => new FakeNode(),
    resume: () => Promise.resolve(),
    decodeAudioData: (bytes: ArrayBuffer) => {
      const head = new Uint8Array(bytes, 0, 3);
      const id = new DataView(bytes).getUint32(head[0] === 0x49 ? 12 : 0, true);
      decoded.push(id);
      during.push(storage.get('engine.decoding') ?? '');
      const f = files[id];
      if (!f) return Promise.reject(new Error('EncodingError'));
      const length = Math.round(f.seconds * sampleRate);
      return Promise.resolve({
        length,
        numberOfChannels: f.channels,
        duration: f.seconds,
        sampleRate,
        getChannelData: () => f.samples ?? new Float32Array(0),
      });
    },
  } as unknown as AudioContext;
  const hooks = { changed() {}, started() {}, advanced() {}, ended() {}, failed() {} };
  const t = new Transport(ctx, new FakeNode() as unknown as AudioNode, hooks);
  made.push(t);
  return { t, during };
}

const item = (trackId: number, seconds: number, o: Partial<PlayItem> = {}): PlayItem => ({
  trackId,
  durationMs: Math.round(seconds * 1000),
  approximateSeek: false,
  meta: null,
  gainDb: 0,
  ...o,
});
const gapless = (next: PlayItem): Next => ({
  item: next,
  join: 'gapless',
  fade: 0,
  outAt: null,
  inAt: 0,
});
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });
const settle = (ms = 50): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('a same-track load (ADR-237)', () => {
  it('plays the playing track at the gain the reload brings', async () => {
    const { t } = setup();
    t.load(item(7, 200), 0, true, null); // first play: not measured yet, 0 dB
    await settle(0);
    expect(t.cur.trackGain.gain.value).toBeCloseTo(1);
    // The analyzer measured it meanwhile; Previous (more than 3 s in) loads it again at −8 dB,
    // and the `player.next` that follows carries the same gain.
    t.load(item(7, 200, { gainDb: -8 }), 0, true, null);
    t.setGain(-8);
    expect(t.cur.trackGain.gain.value).toBeCloseTo(10 ** (-8 / 20));
  });
});

describe('the decoded-buffer cap (ADR-008, ADR-590)', () => {
  it('drops a current track that decodes over the cap (5.1 budgeted as stereo), and plays on', async () => {
    files = { 1: { seconds: 600, channels: 6 }, 2: { seconds: 60, channels: 2 } };
    const { t } = setup();
    t.capMb = 300;
    t.load(item(1, 600), 0, true, gapless(item(2, 60)));
    await waitFor(() => {
      expect(decoded).toEqual([1]);
    });
    await settle();
    expect(t.held).toEqual([]);
    expect(t.bytes).toBe(0);
    expect(t.cur).toMatchObject({ kind: 'element', playing: true, trackId: 1 });
    // What it really takes is remembered: a seek prepares again without decoding again.
    t.seek(30);
    await settle();
    expect(decoded).toEqual([1]);
  });

  it('drops a next track that decodes over the cap, keeping the current one', async () => {
    files = { 1: { seconds: 60, channels: 2 }, 2: { seconds: 600, channels: 6 } };
    const { t } = setup();
    t.load(item(1, 60), 0, true, gapless(item(2, 600)));
    await waitFor(() => {
      expect(decoded).toEqual([1, 2]);
    });
    await settle();
    expect(t.held).toEqual([1]);
    expect(t.bytes).toBeLessThanOrEqual(300e6);
  });

  it('never decodes a file far larger than its stated length (a stale or crafted header)', async () => {
    // An MP3 whose Xing header says 2 s, over 100 MB of 8 kbit/s frames: tens of GB decoded.
    files = {
      1: { seconds: 2, channels: 2, bytes: 100e6, type: 'audio/mpeg' },
      2: { seconds: 3, channels: 2, bytes: 60_000, type: 'audio/mpeg' },
    };
    const { t } = setup();
    t.load(item(1, 2), 0, true, gapless(item(2, 3)));
    // The concatenated mix that kept its first part's header: 5 s stated, 4.9 MB (305 s).
    files[3] = { seconds: 305, channels: 2, bytes: 4_880_000, type: 'audio/mpeg' };
    await settle();
    expect(read).toEqual([]);
    expect(decoded).toEqual([]);
    expect(t.cur).toMatchObject({ kind: 'element', playing: true, trackId: 1 });
    t.load(item(2, 3), 0, true, gapless(item(3, 5)));
    await waitFor(() => {
      expect(decoded).toEqual([2]);
    });
    await settle();
    expect(read).toEqual([2, 3]); // read, its tag skipped, then refused: never decoded
    expect(t.held).toEqual([2]);
    // Lossless files may take far more per second.
    files[4] = { seconds: 5, channels: 2, bytes: 4_880_000, type: 'audio/flac' };
    t.load(item(2, 3), 0, true, gapless(item(4, 5)));
    await waitFor(() => {
      expect(decoded).toEqual([2, 4]);
    });
    // An MP3's ID3v2 tag isn't audio: a 3 s interlude with an 8 MB cover still decodes.
    const tag = 8_000_000; // syncsafe: 7 bits a byte
    files[5] = {
      seconds: 3,
      channels: 2,
      bytes: tag + 10 + 60_000,
      type: 'audio/mpeg',
      head: [
        0x49,
        0x44,
        0x33,
        4,
        0,
        0,
        (tag >> 21) & 127,
        (tag >> 14) & 127,
        (tag >> 7) & 127,
        tag & 127,
      ],
    };
    t.load(item(2, 3), 0, true, gapless(item(5, 3)));
    await waitFor(() => {
      expect(decoded).toEqual([2, 4, 5]);
    });
  });

  it('marks what it decodes, and doesn’t decode again what a crashed engine was decoding', async () => {
    files = { 1: { seconds: 3, channels: 2 }, 2: { seconds: 3, channels: 2 } };
    const first = setup();
    first.t.load(item(1, 3), 0, true, gapless(item(2, 3)));
    await waitFor(() => {
      expect(decoded).toEqual([1, 2]);
    });
    await settle();
    expect(first.during).toEqual(['[1]', '[2]']);
    expect(storage.get('engine.decoding')).toBe('[]');
    // The engine went down decoding track 1; the new one plays it on the element only.
    storage.set('engine.decoding', '[1]');
    decoded = [];
    const { t } = setup();
    expect(storage.has('engine.decoding')).toBe(false);
    t.load(item(1, 3), 0, true, gapless(item(2, 3)));
    await settle();
    expect(decoded).toEqual([]);
    expect(t.cur).toMatchObject({ kind: 'element', playing: true, trackId: 1 });
  });
});

describe('the element → buffer handoff (ADR-008, ADR-591)', () => {
  const SR = 8_000;
  let seed = 7;
  const noise = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;

  /** Plays track 1 from `at` on an approximate format (seeked away), its tap hearing `heard`. */
  function handoffFrom(at: number, samples: Float32Array, heard: number) {
    const seconds = samples.length / SR;
    files = { 1: { seconds, channels: 1, samples }, 2: { seconds: 3, channels: 1 } };
    const { t } = setup(SR);
    t.tap = {
      capture: (n: number) =>
        Promise.resolve({
          start: 0,
          data: samples.slice(Math.round(heard * SR), Math.round(heard * SR) + n),
        }),
    } as unknown as Transport['tap'];
    t.load(item(1, seconds, { approximateSeek: true }), at, true, gapless(item(2, 3)));
    const element = t.elements[0].element as unknown as { duration: number };
    element.duration = seconds;
    return t;
  }
  const peaks = async (): Promise<number[]> =>
    Promise.all(
      vi.mocked(locate).mock.results.map(async (r) => {
        const { peak } = (await r.value) as Awaited<ReturnType<typeof locate>>;
        return peak;
      }),
    );

  it('hands off where the element is heard (the control)', async () => {
    const track = Float32Array.from({ length: SR * 60 }, noise);
    const t = handoffFrom(20, track, 20);
    await waitFor(() => {
      expect(t.log.handoffs).toHaveLength(1);
    });
    expect(t.cur.kind).toBe('buffer');
    expect(vi.mocked(locate)).toHaveBeenCalledTimes(1);
  });

  it('before any seek, keeps trying past a miss or two (a tap glitch heals)', async () => {
    const track = Float32Array.from({ length: SR * 60 }, noise);
    files = { 1: { seconds: 60, channels: 1, samples: track }, 2: { seconds: 3, channels: 1 } };
    const { t } = setup(SR);
    // The first three captures are glitched (heard elsewhere); then the element is heard.
    let captures = 0;
    t.tap = {
      capture: (n: number) => {
        const at = (captures++ < 3 ? 40 : 0) * SR;
        return Promise.resolve({ start: 0, data: track.slice(at, at + n) });
      },
    } as unknown as Transport['tap'];
    t.load(item(1, 60), 0, true, gapless(item(2, 3)));
    await waitFor(() => {
      expect(t.log.handoffs).toHaveLength(1);
    });
    expect(vi.mocked(locate)).toHaveBeenCalledTimes(4);
  });

  it('tries twice per seek when the audio is outside the window, then stays on the element', async () => {
    // The seek error is 10 s, past the ±0.62 s window: no attempt can match.
    const track = Float32Array.from({ length: SR * 60 }, noise);
    const t = handoffFrom(20, track, 30);
    await waitFor(() => {
      expect(vi.mocked(locate)).toHaveBeenCalledTimes(2);
    });
    await settle(800);
    expect(vi.mocked(locate)).toHaveBeenCalledTimes(2);
    expect(t.log.handoffs).toEqual([]);
    expect(t.cur).toMatchObject({ kind: 'element', playing: true });
    expect(Math.max(...(await peaks()))).toBeLessThan(0.9);
    // A new seek is a new chance, again bounded.
    t.seek(40);
    await waitFor(() => {
      expect(vi.mocked(locate)).toHaveBeenCalledTimes(4);
    });
    await settle(800);
    expect(vi.mocked(locate)).toHaveBeenCalledTimes(4);
    expect(t.log.handoffs).toEqual([]);
  });

  it('never jumps to a repeated bar when the true position is outside the window', async () => {
    // Looped music: one 1.875 s bar (128 BPM) over and over, each repeat a little different, as a
    // lossy encode makes it. The element says 6 s; the audio is at 10 s, outside the ±3 s window,
    // which holds three copies of the bar that each match at ≥ 0.9.
    const bar = Math.round(1.875 * SR);
    const loop = Float32Array.from({ length: bar }, noise);
    const track = Float32Array.from(
      { length: SR * 300 },
      (_, i) => (loop[i % bar] ?? 0) + 0.02 * noise(),
    );
    const t = handoffFrom(6, track, 10);
    await waitFor(() => {
      expect(vi.mocked(locate)).toHaveBeenCalledTimes(2);
    });
    await settle(800);
    expect(Math.min(...(await peaks()))).toBeGreaterThanOrEqual(0.9);
    expect(t.log.handoffs).toEqual([]);
    expect(t.cur).toMatchObject({ kind: 'element', playing: true });
  });

  it('doesn’t correlate silence', async () => {
    const t = handoffFrom(20, new Float32Array(SR * 60), 20);
    await settle(1200);
    expect(vi.mocked(locate)).not.toHaveBeenCalled();
    expect(t.log.handoffs).toEqual([]);
  });
});
