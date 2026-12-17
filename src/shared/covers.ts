// Cover art (phase-1 §1.2): limits, names and URLs shared by the scanner, main, the tasks
// window and the UI. Nothing here decodes an image; `imageMime` only reads magic bytes.
import { z } from 'zod';
import { SCHEME_MEDIA } from './constants';

/** Clusters the k-means looks for; also the most a palette holds. */
export const SWATCHES_MAX = 8;

/** One cluster of a cover's pixels: its mean color and its share of the pixels. */
export const SwatchSchema = z.strictObject({
  l: z.number().min(0).max(1),
  c: z.number().min(0).max(0.5),
  h: z.number().min(0).max(360),
  weight: z.number().min(0).max(1),
});
export type Swatch = z.output<typeof SwatchSchema>;
export const SwatchesSchema = z.array(SwatchSchema).max(SWATCHES_MAX);

/** Thumbnail edge lengths the tasks window makes, served as nusic-media://art/<hash>/<size>. */
export const ART_SIZES = [64, 256, 1024] as const;
export type ArtSize = (typeof ART_SIZES)[number];

/** Larger cover files are never stored or decoded: the album gets the placeholder. */
export const COVER_MAX_BYTES = 20 * 1024 * 1024;
/** Images wider or taller than this are never decoded. */
export const COVER_MAX_SIDE = 10_000;
/** Cap on one thumbnail coming back from the tasks window (a 1024 px WebP is far smaller). */
export const THUMB_MAX_BYTES = 4 * 1024 * 1024;

/** SHA-256 of the original bytes, lowercase hex. */
export const CoverHashSchema = z.string().regex(/^[0-9a-f]{64}$/);

export const coverMimes = ['image/jpeg', 'image/png', 'image/gif', 'image/webp'] as const;
export type CoverMime = (typeof coverMimes)[number];

/** The image type from magic bytes, or null for anything Nusic does not accept as a cover. */
export function imageMime(b: Uint8Array): CoverMime | null {
  const at = (bytes: readonly number[], o = 0): boolean => bytes.every((x, i) => b[o + i] === x);
  if (at([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (at([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (at([0x47, 0x49, 0x46, 0x38])) return 'image/gif'; // GIF8
  if (at([0x52, 0x49, 0x46, 0x46]) && at([0x57, 0x45, 0x42, 0x50], 8)) return 'image/webp';
  return null;
}

/** Folder images used when a file has no usable embedded cover, best first. */
const COVER_FILE = /^(cover|folder|front)\.(jpe?g|png|webp|gif)$/i;
export const isCoverFileName = (name: string): boolean => COVER_FILE.test(name);
/** Sort rank of a folder image name: cover before folder before front. */
export function coverFileRank(name: string): number {
  const base = name.slice(0, name.lastIndexOf('.')).toLowerCase();
  return ['cover', 'folder', 'front'].indexOf(base);
}

export const artUrl = (hash: string, size: ArtSize): string =>
  `${SCHEME_MEDIA}://art/${hash}/${String(size)}`;

const side = z.number().int().min(1).max(COVER_MAX_SIDE);
const ThumbSchema = z.object({
  size: z.literal(ART_SIZES),
  bytes: z
    .custom<Uint8Array>((b) => b instanceof Uint8Array)
    .refine((b) => b.byteLength <= THUMB_MAX_BYTES && imageMime(b) === 'image/webp'),
});

/**
 * What the tasks window reports for one cover. It handles untrusted bytes, so main treats this
 * as untrusted too: one WebP of each size, within the caps. `crashed` and `timeout` are main's.
 */
export const CoverResultSchema = z.discriminatedUnion('ok', [
  z.object({
    hash: CoverHashSchema,
    ok: z.literal(true),
    width: side,
    height: side,
    thumbs: z
      .array(ThumbSchema)
      .length(ART_SIZES.length)
      .refine((ts) => new Set(ts.map((t) => t.size)).size === ART_SIZES.length),
  }),
  z.object({
    hash: CoverHashSchema,
    ok: z.literal(false),
    reason: z.enum(['too_large', 'undecodable', 'crashed', 'timeout']),
  }),
]);
export type CoverResult = z.output<typeof CoverResultSchema>;

/** A download's cover: its thumbnail, center-cropped to a square of this many px (§2.4 step 4). */
export const ART_MIN_SIDE = 500;
export const ART_MAX_SIDE = 1400;
/** Cap on the JPEG the tasks window returns (a 1400 px JPEG is well under it). */
export const ART_MAX_BYTES = 4 * 1024 * 1024;
/** One request to the tasks window; main keeps several in flight (one per running download). */
export const ArtIdSchema = z.string().regex(/^[0-9a-f-]{36}$/);

/** The tasks window's square JPEG for one thumbnail. Untrusted, like CoverResult. */
export const ArtResultSchema = z.discriminatedUnion('ok', [
  z.object({
    id: ArtIdSchema,
    ok: z.literal(true),
    side: z.number().int().min(ART_MIN_SIDE).max(ART_MAX_SIDE),
    bytes: z
      .custom<Uint8Array>((b) => b instanceof Uint8Array)
      .refine((b) => b.byteLength <= ART_MAX_BYTES && imageMime(b) === 'image/jpeg'),
  }),
  z.object({
    id: ArtIdSchema,
    ok: z.literal(false),
    reason: z.enum(['too_large', 'undecodable', 'crashed', 'timeout']),
  }),
]);
export type ArtResult = z.output<typeof ArtResultSchema>;

/**
 * The tasks window's palette of a cover's 64 px thumbnail (phase-6 §6.3): k-means clusters in
 * OKLab. Untrusted, like CoverResult; the schema bounds every number.
 */
export const SwatchResultSchema = z.discriminatedUnion('ok', [
  z.object({ id: ArtIdSchema, ok: z.literal(true), swatches: SwatchesSchema }),
  z.object({
    id: ArtIdSchema,
    ok: z.literal(false),
    reason: z.enum(['undecodable', 'crashed', 'timeout']),
  }),
]);
export type SwatchResult = z.output<typeof SwatchResultSchema>;
