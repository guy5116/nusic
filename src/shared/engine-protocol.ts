// Messages over the engine ↔ UI MessagePort (architecture.md §4, §7).
import { z } from 'zod';
import type { Eq } from './eq';
import type { OutputApply } from './output';
import { DeckStateSchema } from './player';

export const PORT_MESSAGE_TYPE = 'nusic:engine-port';

/**
 * The preload hands a brokered port to its page as `{ type, peer }` (architecture.md §4): the
 * engine keeps one port per peer (the UI and the mini player), the others have one peer, the
 * engine. Returns the peer, or null for any other message.
 */
export function portPeer(data: unknown): string | null {
  if (typeof data !== 'object' || data === null) return null;
  const { type, peer } = data as { type?: unknown; peer?: unknown };
  return type === PORT_MESSAGE_TYPE && typeof peer === 'string' ? peer : null;
}

/** A peer asks for visualizer frames, or stops (architecture.md §7: no subscriber, no frames). */
export const ToEngineSchema = z.object({ type: z.enum(['viz.subscribe', 'viz.unsubscribe']) });
export type ToEngine = z.output<typeof ToEngineSchema>;

/** Bins of the spectrum and samples of each channel in a visualizer frame. */
export const VIZ_BINS = 1024;
const bytes = z.instanceof(Uint8Array).refine((a) => a.length === VIZ_BINS);
/**
 * A visualizer frame, at most 60 a second while a peer is subscribed: the mix's spectrum (byte
 * dB, 0 Hz to half `rate`) and each channel's latest samples (128 is silence). `t` is the
 * engine's wall clock in ms, `rate` the context's sample rate (ADR-471).
 */
export const VizMessageSchema = z.object({
  type: z.literal('viz'),
  t: z.number(),
  rate: z.number().positive(),
  freq: bytes,
  timeL: bytes,
  timeR: bytes,
});
export type VizFrame = z.output<typeof VizMessageSchema>;

/** Deck state: on every discrete change, and position at most every 200 ms while playing. */
export const DeckMessageSchema = z.object({ type: z.literal('state'), state: DeckStateSchema });
/** The preview deck started or stopped playing a clip (phase-2 §2.6). */
export const PreviewMessageSchema = z.object({
  type: z.literal('preview'),
  playing: z.boolean(),
  /** The clip couldn't be played. */
  failed: z.boolean(),
});

/** `window.nusicEngineDebug`: hooks for E2E tests; compiled out of release builds. */
export interface EngineDebug {
  /** Peak level after the limiter, 0..1. */
  level(): number;
  /** The mix bus: every deck before the master volume (seek accuracy, ADR-018, ADR-045). */
  tap(): AudioNode;
  state(): {
    paused: boolean;
    seeking: boolean;
    /** The current deck's position. */
    currentTime: number;
    /** The deck's duration (the library's when known) and the element's own estimate. */
    duration: number;
    elementDuration: number;
    src: string;
    trackId: number | null;
    volume: number;
    muted: boolean;
    /** Master gain after the perceptual curve. */
    gain: number;
    /** The decks' mix: below 1 while a preview ducks it. */
    mix: number;
    /** The preview deck (ADR-143). */
    preview: { paused: boolean; src: string };
    /** The MediaSession anchor (ADR-007): plays with the transport, never muted. */
    anchor: { paused: boolean; muted: boolean; loop: boolean; src: string };
    /** Engine v2 (4.1): the current deck's kind, decoded buffers held, and what happened. */
    deck: 'element' | 'buffer';
    buffers: number[];
    bytes: number;
    peakBytes: number;
    handoffs: { frame: number; offset: number; peak: number }[];
    joins: { at: number; fade: number; kind: string; trackId: number }[];
    sampleRate: number;
    /** When the last `player.load` arrived: audio clock and wall clock (timeOrigin + now). */
    lastLoad: { ctx: number; wall: number } | null;
    /** Element decks not paused: at most one outside a fade (ADR-227). */
    elementsPlaying: number;
    /** Speed, the element's own rate, the A–B loop and the sleep fade's gain (4.4). */
    speed: number;
    elementRate: number;
    loop: { a: number; b: number | null } | null;
    sleepGain: number;
    /** The context's output device and the last `output.apply` (4.3). */
    /** `switches`: the `setSinkId` calls since the context was made. */
    output: { sinkId: string; applied: OutputApply | null; switches: number };
    /** Peers subscribed to visualizer frames, and the frames posted since the engine started. */
    viz: { peers: string[]; posted: number };
    /** The audio context's state: `suspended` while it sleeps (ADR-564). */
    context: string;
  };
  /** The next `frames` frames of the mix (mono) on the engine's worklet tap. */
  capture(frames: number): Promise<{ start: number; samples: number[] }>;
  /** The audio-clock frame of the next mix frame louder than `level`. */
  onset(level: number): Promise<number>;
  /**
   * Two tracks decoded and joined gapless in an OfflineAudioContext at `rate`, through the
   * engine's graph and its BufferDeck scheduling (testing.md §4). Returns channel 0 from
   * `seam − before` to `seam + after`, and each track's decoded length in frames.
   */
  renderGapless(
    ids: [number, number],
    rate: number,
    window: { before: number; after: number },
  ): Promise<{ seam: number; samples: number[]; frames: number[] }>;
  /**
   * Two seconds of a tone at `freq` Hz (0: seeded white noise) at amplitude `amp`, rendered at
   * `rate` through the engine's graph with this EQ, balance and mono (testing.md §4): on both
   * channels, as a mono file, or on the left channel only. Each output channel's peak over the
   * whole render, and its RMS over the second half.
   */
  renderOutput(o: {
    eq: Eq | null;
    balance: number;
    mono: boolean;
    freq: number;
    amp: number;
    input: 'stereo' | 'mono' | 'left';
    rate: number;
    /** false: what the limiter puts out, without the ceiling after it (ADR-245). */
    ceiling?: boolean;
  }): Promise<{ peak: number[]; rms: number[] }>;
}

/**
 * Made-up frames for the visualizer tests:
 * - `gated`: loud noise across the spectrum, on for half of each period and silent for the rest;
 * - `alternate`: the lows loud, then the highs, in turn each half period;
 * - `random`: every frame a new random spectrum and waveform;
 * - `tone`: one steady low tone;
 * - `music`: something like a song, for screenshots.
 */
export type VizSignal = 'gated' | 'alternate' | 'random' | 'tone' | 'music';

/** `window.nusicVizDebug` in the UI: hooks for E2E tests; compiled out of release builds. */
export interface VizDebug {
  /** Frames of `signal` (with a period of 1 / `hz` s) in place of the engine's; null: the engine's. */
  drive(signal: VizSignal | null, hz?: number): void;
  /** Frames drawn so far by the visualizer at a place. */
  frames(place: 'stage' | 'bar'): number;
  /**
   * For `ms`, each frame drawn at `place` as the mean relative luminance of a 3×3 grid of its
   * canvas, painted over the theme's `--surface-0` (without Stage's scrim: the worst case).
   */
  record(place: 'stage' | 'bar', ms: number): Promise<{ t: number[]; tiles: number[][] }>;
  /**
   * The beat glow (7.5) without its pace: a new level every frame (the theme's glide stays).
   * Applies to glows mounted after the call; the flash test shows it would fail them.
   */
  beatUnpaced(on: boolean): void;
}

export type FromEngine =
  z.output<typeof DeckMessageSchema> | z.output<typeof PreviewMessageSchema> | VizFrame;
