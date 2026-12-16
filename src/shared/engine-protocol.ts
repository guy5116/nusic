// Messages over the engine ↔ UI MessagePort (architecture.md §4, §7).
import { z } from 'zod';
import { DeckStateSchema } from './player';

export const PORT_MESSAGE_TYPE = 'nusic:engine-port';

export type ToEngine = { type: 'viz.subscribe' } | { type: 'viz.unsubscribe' };

/** Deck state: on every discrete change, and position at most every 200 ms while playing. */
export const DeckMessageSchema = z.object({ type: z.literal('state'), state: DeckStateSchema });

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
    /** The MediaSession anchor (ADR-007): plays with the transport, never muted. */
    anchor: { paused: boolean; muted: boolean; loop: boolean; src: string };
  };
}

export type FromEngine =
  | z.output<typeof DeckMessageSchema>
  | {
      type: 'viz';
      t: number;
      freq: Uint8Array;
      timeL: Uint8Array;
      timeR: Uint8Array;
    };
