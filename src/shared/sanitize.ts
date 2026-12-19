// The path-component sanitizer (naming.md §2, steps 1–6). Every name Nusic writes into a library
// comes through here, the same on every OS, so a library stays valid when it moves. Collisions
// and containment (steps 7–8) need the filesystem and live in src/main/downloads/filing.ts.
// Shared, so the import sheet's naming preview shows the names filing will use (phase-2 §2.5).

/** C0 and C1 controls, DEL, and the bidirectional marks, embeddings, overrides and isolates. */
// eslint-disable-next-line no-control-regex -- removing controls is the point
const CONTROLS = /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu;
// eslint-disable-next-line no-control-regex -- removing controls is the point
export const C0_C1 = /[\u0000-\u001f\u007f-\u009f]/gu;
const FORBIDDEN = /[/\\:*?"<>|]/gu;
/**
 * Windows device names, alone or before an extension ("CON", "con.mp3", "LPT9 .flac"). Windows
 * reads the Latin-1 superscripts ¹ ² ³ as digits too, and lists COM0 and LPT0 (ADR-576).
 */
const RESERVED = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(?=\s*(?:\.|$))/iu;

export const COMPONENT_MAX_BYTES = 200;
const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const utf8 = new TextEncoder();
const bytes = (s: string): number => utf8.encode(s).byteLength;

/** Collapses whitespace, trims it, and drops trailing dots (Windows ignores them). */
const tidy = (s: string): string =>
  s
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/[.\s]+$/u, '');

function truncate(s: string, max: number): string {
  if (bytes(s) <= max) return s;
  let out = '';
  let n = 0;
  for (const { segment } of segmenter.segment(s)) {
    n += bytes(segment);
    if (n > max) break;
    out += segment;
  }
  return out;
}

/**
 * One safe path component of at most `maxBytes` UTF-8 bytes. Never empty, `.` or `..`, never a
 * Windows device name, never a separator or a character Windows refuses, and stable: sanitizing
 * the result again changes nothing. A leading dot becomes `_`, so nothing Nusic files is hidden
 * or skipped by the scanner's dot-folder rule.
 */
export function sanitizeComponent(input: string, maxBytes = COMPONENT_MAX_BYTES): string {
  // Controls go before NFC: a mark removed after composing could leave a decomposed pair.
  let s = tidy(input.replace(CONTROLS, '').normalize('NFC').replace(FORBIDDEN, '_'));
  // Shorten first: dropping a long grapheme can leave a bare device name ("CON" + combining
  // marks). The `_` these add only lengthens the head, so cutting the tail again keeps it.
  s = tidy(truncate(s, maxBytes)).replace(/^\./u, '_').replace(RESERVED, '$1_');
  s = tidy(truncate(s, maxBytes));
  return s === '' ? 'Unknown' : s;
}

/** Room kept in a file name for a collision suffix such as ` (12)`. */
export const SUFFIX_ROOM = 6;

/** A file name: the sanitized stem, shortened to leave room for a suffix, plus `.ext`. */
export function fileStem(stem: string, ext: string): string {
  return sanitizeComponent(stem, COMPONENT_MAX_BYTES - SUFFIX_ROOM - bytes(`.${ext}`));
}

/**
 * Tag text: NFC, no C0 or C1 controls (a NUL cannot even reach a process argument), trimmed, at
 * most `maxChars` code points. Bidi marks stay: they are text, and the UI renders text only.
 */
export function tagText(s: string, maxChars = 1000): string {
  const clean = s.replace(C0_C1, '').normalize('NFC').trim();
  return Array.from(clean).slice(0, maxChars).join(''); // code points, as the cap is defined
}
