// Messages over the engine ↔ UI MessagePort (architecture.md §4, §7).
import { z } from 'zod';
import { DeckStateSchema } from './player';

export const PORT_MESSAGE_TYPE = 'nusic:engine-port';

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

/** `window.nusicEngineDebug`: read-only hooks for E2E tests. */
export interface EngineDebug {
  /** Peak level after the limiter, 0..1. */
  level(): number;
  /** The deck's output, for measuring what it plays (seek accuracy, ADR-018). */
  tap(): AudioNode;
  state(): {
    paused: boolean;
    seeking: boolean;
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
  };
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
