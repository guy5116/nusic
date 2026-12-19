// Nothing a theme pack brings may move (security.md §8: nothing flashes faster than 3 Hz;
// ADR-551). Its stylesheet may not animate or inline an image, and its pictures are single
// frames: no animated PNG or WebP, no SVG animation. Checked as a pack is imported, after
// `readPack`'s checks.
import { themeCssProblem } from '../../shared/theme/css';

/** An animated PNG has an `acTL` chunk before its image data. */
function animatedPng(b: Buffer): boolean {
  for (let at = 8; at + 8 <= b.length; at += 12 + b.readUInt32BE(at)) {
    const type = b.toString('latin1', at + 4, at + 8);
    if (type === 'acTL') return true;
    if (type === 'IDAT' || type === 'IEND') return false;
  }
  return false;
}

/** An animated WebP sets VP8X's animation flag and holds ANIM and ANMF chunks. */
function animatedWebp(b: Buffer): boolean {
  for (let at = 12; at + 8 <= b.length;) {
    const type = b.toString('latin1', at, at + 4);
    if (type === 'ANIM' || type === 'ANMF') return true;
    if (type === 'VP8X' && ((b[at + 8] ?? 0) & 0x02) !== 0) return true;
    const size = b.readUInt32LE(at + 4);
    at += 8 + size + (size & 1);
  }
  return false;
}

/**
 * SMIL (`<animate…>`, `<set>`, with or without a namespace prefix), CSS animation, and embedded
 * images, which may be animated.
 */
const SVG_MOTION = /<(?:[\w.-]+:)?(?:animate[\w]*|set)[\s/>]|animation|keyframes|data:/i;

/**
 * An SVG's text as its stylesheets read it: comments and CDATA markers gone (they split a word in
 * two), character references decoded. A CSS escape (`anim\61tion`) counts as motion itself.
 */
function svgMoves(b: Buffer): boolean {
  const text = b
    .toString('utf8')
    .replace(/<!--[\s\S]*?-->|<!\[CDATA\[|\]\]>/g, '')
    .replace(/&#(x[\da-f]+|\d+);?/gi, (_, n: string) => {
      const c = n[0] === 'x' || n[0] === 'X' ? parseInt(n.slice(1), 16) : Number(n);
      return c <= 0x10ffff ? String.fromCodePoint(c) : '';
    });
  return text.includes('\\') || SVG_MOTION.test(text);
}

/** Whether the pack file `name` could move once drawn. */
export function moves(name: string, bytes: Buffer): boolean {
  // A pack's one stylesheet is custom.css (pack.ts's PACK_FILE allows no other).
  if (name.endsWith('.css')) return themeCssProblem(bytes.toString('utf8')) === 'motion';
  if (name.endsWith('.png')) return animatedPng(bytes);
  if (name.endsWith('.webp')) return animatedWebp(bytes);
  if (name.endsWith('.svg')) return svgMoves(bytes);
  return false;
}
