// The hidden tasks window (architecture.md §1, ADR-015, ADR-057): decodes each cover once and
// makes 64, 256 and 1024 px WebP thumbnails. Main sends original bytes and validates what comes
// back. A cover over the limits is refused from its header, before anything decodes it.
import { ART_SIZES, COVER_MAX_SIDE, type CoverResult } from '../shared/covers';
import { imageSize } from './image-size';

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
