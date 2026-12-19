// The hidden tasks window (architecture.md §1, ADR-015, ADR-057): decodes each cover once and
// makes 64, 256 and 1024 px WebP thumbnails, crops a download's thumbnail to a square JPEG
// for its cover (phase-2 §2.4), extracts a thumbnail's palette for dynamic color (6.3), and draws
// Rewind's cards (7.6). Main sends bytes and validates what comes back. An image over the limits
// is refused from its header, before anything decodes it.
import {
  ART_MAX_SIDE,
  ART_MIN_SIDE,
  ART_SIZES,
  COVER_MAX_SIDE,
  type ArtResult,
  type CoverResult,
  type SwatchResult,
} from '../shared/covers';
import { imageSize } from '../shared/image-size';
import { extractPalette } from '../shared/theme/art';
import { rewindCards } from './rewind';

const LARGEST_FIRST = ART_SIZES.toSorted((a, b) => b - a);

async function thumbnails(hash: string, bytes: Uint8Array): Promise<CoverResult> {
  const fail = (reason: 'too_large' | 'undecodable'): CoverResult => ({ hash, ok: false, reason });
  const header = imageSize(bytes);
  if (!header) return fail('undecodable');
  if (header.width > COVER_MAX_SIDE || header.height > COVER_MAX_SIDE) return fail('too_large');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  } catch {
    return fail('undecodable');
  }
  try {
    const { width, height } = bitmap; // EXIF orientation applied
    if (width > COVER_MAX_SIDE || height > COVER_MAX_SIDE) return fail('too_large');
    const thumbs: { size: (typeof ART_SIZES)[number]; bytes: Uint8Array }[] = [];
    // Each step scales the previous one down (never up), which keeps small sizes sharp.
    let source: CanvasImageSource = bitmap;
    for (const size of LARGEST_FIRST) {
      const scale = Math.min(1, size / Math.max(width, height));
      const canvas = new OffscreenCanvas(
        Math.max(1, Math.round(width * scale)),
        Math.max(1, Math.round(height * scale)),
      );
      const ctx = canvas.getContext('2d');
      if (!ctx) return fail('undecodable');
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
      const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.85 });
      thumbs.push({ size, bytes: new Uint8Array(await blob.arrayBuffer()) });
      source = canvas;
    }
    return { hash, ok: true, width, height, thumbs };
  } catch {
    return fail('undecodable');
  } finally {
    bitmap.close();
  }
}

window.nusic.on('covers.decode', ({ hash, bytes }) => {
  void thumbnails(hash, bytes).then((result) => window.nusic.covers.done(result));
});

/**
 * The largest centered square of a thumbnail, scaled to 500–1400 px (phase-2 §2.4 step 4,
 * ADR-123): YouTube's 16:9 thumbnails lose their sides, smaller ones are scaled up to 500 px.
 */
async function square(id: string, bytes: Uint8Array): Promise<ArtResult> {
  const fail = (reason: 'too_large' | 'undecodable'): ArtResult => ({ id, ok: false, reason });
  const header = imageSize(bytes);
  if (!header) return fail('undecodable');
  if (header.width > COVER_MAX_SIDE || header.height > COVER_MAX_SIDE) return fail('too_large');
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  } catch {
    return fail('undecodable');
  }
  try {
    const { width, height } = bitmap;
    if (width > COVER_MAX_SIDE || height > COVER_MAX_SIDE) return fail('too_large');
    const crop = Math.min(width, height);
    const side = Math.min(ART_MAX_SIDE, Math.max(ART_MIN_SIDE, crop));
    const canvas = new OffscreenCanvas(side, side);
    const ctx = canvas.getContext('2d');
    if (!ctx) return fail('undecodable');
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(bitmap, (width - crop) / 2, (height - crop) / 2, crop, crop, 0, 0, side, side);
    const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
    return { id, ok: true, side, bytes: new Uint8Array(await blob.arrayBuffer()) };
  } catch {
    return fail('undecodable');
  } finally {
    bitmap.close();
  }
}

window.nusic.on('art.square', ({ id, bytes }) => {
  void square(id, bytes).then((result) => window.nusic.art.done(result));
});

/** Pixels the palette is read from, at most: a 64 px thumbnail fits as it is. */
const PALETTE_SIDE = 64;

/** The k-means palette of a cover's 64 px thumbnail, for dynamic color (phase-6 §6.3). */
async function swatches(id: string, bytes: Uint8Array): Promise<SwatchResult> {
  const fail: SwatchResult = { id, ok: false, reason: 'undecodable' };
  const header = imageSize(bytes);
  if (!header || header.width > COVER_MAX_SIDE || header.height > COVER_MAX_SIDE) return fail;
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>]));
  } catch {
    return fail;
  }
  try {
    const scale = Math.min(1, PALETTE_SIDE / Math.max(bitmap.width, bitmap.height));
    const w = Math.max(1, Math.round(bitmap.width * scale));
    const h = Math.max(1, Math.round(bitmap.height * scale));
    const ctx = new OffscreenCanvas(w, h).getContext('2d');
    if (!ctx) return fail;
    ctx.drawImage(bitmap, 0, 0, w, h);
    return { id, ok: true, swatches: extractPalette(ctx.getImageData(0, 0, w, h).data) };
  } catch {
    return fail;
  } finally {
    bitmap.close();
  }
}

window.nusic.on('covers.swatches', ({ id, bytes }) => {
  void swatches(id, bytes).then((result) => window.nusic.swatches.done(result));
});

/** Rewind's cards as PNGs (ADR-515): drawn from numbers and names, never from an image. */
window.nusic.on('rewind.render', ({ id, rewind }) => {
  void rewindCards(rewind).then(
    (cards) => window.nusic.rewind.done({ id, ok: true, cards }),
    () => window.nusic.rewind.done({ id, ok: false }),
  );
});
