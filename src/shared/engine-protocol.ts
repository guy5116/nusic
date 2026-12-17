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

export type ToEngine = { type: 'viz.subscribe' } | { type: 'viz.unsubscribe' };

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

export type FromEngine =
  | z.output<typeof DeckMessageSchema>
  | z.output<typeof PreviewMessageSchema>
  | {
      type: 'viz';
      t: number;
      freq: Uint8Array;
      timeL: Uint8Array;
      timeR: Uint8Array;
    };
