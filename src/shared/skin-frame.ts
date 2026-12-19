// Messages between the UI and the classic-skin frame (Webamp at `nusic-viz://skin`, ADR-494,
// ADR-495). The frame is untrusted: it parses a user's `.wsz`. It gets the deck's state and the
// song's title, never a path or an ID, and may only say it is ready, that the skin failed, or one
// of a few transport intents, which the UI turns into commands. Each side checks the other's
// origin and every message.
import { z } from 'zod';
import { SKIN_ORIGIN } from './constants';

/** An imported skin's name in `userData/skins`: the SHA-256 of its bytes (ADR-496). */
export const SkinIdSchema = z.string().regex(/^[0-9a-f]{64}$/);

/** The UI's iframe: its own origin; the sandbox allows scripts and same-origin (ADR-495). */
export const SKIN_FRAME = {
  src: (id: string): string => `${SKIN_ORIGIN}/?skin=${id}`,
  sandbox: 'allow-scripts allow-same-origin',
} as const;

const text = z.string().max(1000);
const seconds = z.number().min(0).max(86_400);

/** UI → frame: the deck and the song, on each deck report and track change. */
export const ToSkinSchema = z.strictObject({
  type: z.literal('state'),
  /** The current song; null when nothing is loaded. */
  track: z.strictObject({ title: text, artist: text, album: text, duration: seconds }).nullable(),
  playing: z.boolean(),
  position: seconds,
  volume: z.number().min(0).max(1),
  /** Reduced motion, a hidden page, or covered by Stage: the marquee and the blink hold still. */
  still: z.boolean(),
});
export type ToSkin = z.output<typeof ToSkinSchema>;

/** Frame → UI: ready, the skin failed to load, or a transport intent (ADR-494). */
export const FromSkinSchema = z.union([
  z.strictObject({
    type: z.enum(['ready', 'failed', 'play', 'pause', 'stop', 'next', 'previous']),
  }),
  z.strictObject({ type: z.literal('seek'), to: seconds }),
  z.strictObject({ type: z.literal('volume'), to: z.number().min(0).max(1) }),
]);
export type FromSkin = z.output<typeof FromSkinSchema>;

/** The skin frame's test hook (`window.nusicSkinFrameDebug`); absent from release builds. */
export interface SkinFrameDebug {
  /** Webamp's own view of the deck, and its visualizer (-1 before it starts). */
  state(): { status: string; volume: number; visualizer: number; marqueeStep: number };
  /**
   * Puts the frame on a fixed clock from now (ADR-553): Webamp's intervals (the marquee), its CSS
   * animations and the song's time advance only by `step`, and the UI's messages are ignored.
   */
  fix(): void;
  /** Advances the fixed clock by `ms`. */
  step(ms: number): void;
}
