// Rewind (phase-7 §7.6, ADR-514): a year of listening as story cards, counted on this computer
// from local plays and imported history. Nothing here is sent anywhere.
import { z } from 'zod';
import { TopRowSchema } from './stats';

/** Rows each card lists. */
export const REWIND_TOP = 5;
/** The cards, in order; an exported PNG is named after its card. */
export const REWIND_CARDS = ['hours', 'artists', 'discoveries', 'night'] as const;
export type RewindCard = (typeof REWIND_CARDS)[number];
/** An exported card, in pixels: a phone story's 9:16. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1920;
/** One exported PNG, at most: a card of text and shapes is far smaller. */
export const CARD_MAX_BYTES = 8 * 1024 * 1024;

export const YearSchema = z.number().int().min(1970).max(9999);
const count = z.number().int().nonnegative();

export const RewindSchema = z.object({
  year: YearSchema,
  /** Years with plays, newest first: the picker's choices. */
  years: z.array(YearSchema).max(500),
  plays: count,
  /** Plays that came from imported history. */
  imported: count,
  listenedMs: count,
  artists: z.array(TopRowSchema).max(REWIND_TOP),
  /** Artists first played this year, the most played first; `newArtists` counts them all. */
  discoveries: z.array(TopRowSchema).max(REWIND_TOP),
  newArtists: count,
  /** Songs played most late at night (23:00 to 03:59, local time), and how many plays were. */
  lateNight: z.array(TopRowSchema).max(REWIND_TOP),
  latePlays: count,
});
export type Rewind = z.output<typeof RewindSchema>;

/** The PNG signature: what the tasks window must send back for each card. */
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
export const isPng = (b: Uint8Array): boolean => PNG.every((x, i) => b[i] === x);

/** The tasks window's cards for an export (untrusted until checked: PNGs, bounded). */
export const RewindImagesSchema = z.discriminatedUnion('ok', [
  z.object({
    id: z.uuid(),
    ok: z.literal(true),
    cards: z
      .array(
        z
          .custom<Uint8Array>((b) => b instanceof Uint8Array)
          .refine((b) => b.byteLength <= CARD_MAX_BYTES && isPng(b)),
      )
      .length(REWIND_CARDS.length),
  }),
  z.object({ id: z.uuid(), ok: z.literal(false) }),
]);
export type RewindImages = z.output<typeof RewindImagesSchema>;

/** Hours listened, as the cards show them: tenths under ten hours, whole hours from there. */
export function hoursOf(ms: number): number {
  const h = ms / 3_600_000;
  return h < 10 ? Math.round(h * 10) / 10 : Math.round(h);
}
