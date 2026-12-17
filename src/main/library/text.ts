// Text rules for names, sort keys and identities (data-model.md §Core library, architecture.md §11).
import { artistExceptions } from './artist-exceptions';

// Latin/Greek/Cyrillic combining diacritics only: kana voicing marks (U+3099) must survive.
const DIACRITICS = /[̀-ͯ]/g;

/** NFKD, diacritics stripped, lowercased, whitespace collapsed. Used for `*_norm` and identities. */
export function normalize(s: string): string {
  return s
    .normalize('NFKD')
    .replace(DIACRITICS, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * `sort_key`: a tag-provided sort name wins; otherwise the normalized text without a leading
 * article. Binary (code point) order then puts non-Latin scripts after Latin.
 */
export function sortKey(text: string, tagSort?: string | null): string {
  const fromTag = tagSort?.trim();
  if (fromTag) return normalize(fromTag);
  const n = normalize(text);
  const stripped = n.replace(/^(the|a|an) (?=\S)/, '');
  return stripped || n;
}

export type ArtistRole = 'primary' | 'featured';
export interface ArtistCredit {
  name: string;
  role: ArtistRole;
}

const FEAT = /\s*[([]?\s*\b(?:feat\.?|ft\.|featuring)\s+/i;
const SEPARATOR = /(\s*[&,;]\s*)/;
const canon = (s: string): string =>
  normalize(s)
    .replace(/\s*([&,;])\s*/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim();
const exceptions = new Set(artistExceptions.map(canon));

/** Splits on `&`, `,` and `;`, keeping names from the exceptions list whole. */
function splitNames(text: string): string[] {
  const parts = text.split(SEPARATOR); // [name, sep, name, sep, name]: names at even indexes
  const names: string[] = [];
  let i = 0;
  while (i < parts.length) {
    // The longest run of parts that forms a known name wins; otherwise one part.
    let j = parts.length - 1;
    while (j > i && !exceptions.has(canon(parts.slice(i, j + 1).join('')))) j -= 2;
    names.push(parts.slice(i, j + 1).join(''));
    i = j + 2;
  }
  return names.map((n) => n.replace(/[)\]]+$/, '').trim()).filter((n) => n !== '');
}

/**
 * Splits an artist tag into credits (data-model.md §Artists): names before `feat.`/`ft.` are
 * primary, names after it featured. Duplicates (by normalized name) are dropped.
 */
export function splitArtists(tag: string): ArtistCredit[] {
  const m = FEAT.exec(tag);
  const main = m ? tag.slice(0, m.index) : tag;
  const feat = m ? tag.slice(m.index + m[0].length) : '';
  const credits: ArtistCredit[] = [
    ...splitNames(main).map((name) => ({ name, role: 'primary' as const })),
    ...splitNames(feat).map((name) => ({ name, role: 'featured' as const })),
  ];
  const seen = new Set<string>();
  return credits.filter((c) => {
    const k = normalize(c.name);
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/** Album identity (data-model.md): album artist + title (+ release group when known). */
export function albumIdentity(
  albumArtist: string,
  title: string,
  mbReleaseGroupId: string | null = null,
): string {
  const key = `${normalize(albumArtist)}\u001f${normalize(title)}`;
  return mbReleaseGroupId ? `${key}\u001f${mbReleaseGroupId.toLowerCase()}` : key;
}

/** Jaro–Winkler similarity of two strings, 0–1. */
export function jaroWinkler(a: string, b: string): number {
  if (a === b) return 1;
  if (!a || !b) return 0;
  const range = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const hitA: boolean[] = [];
  const hitB: boolean[] = [];
  let matches = 0;
  for (let i = 0; i < a.length; i++)
    for (let j = Math.max(0, i - range); j < Math.min(b.length, i + range + 1); j++)
      if (!hitB[j] && a[i] === b[j]) {
        hitA[i] = hitB[j] = true;
        matches++;
        break;
      }
  if (matches === 0) return 0;
  let k = 0;
  let swaps = 0;
  for (let i = 0; i < a.length; i++) {
    if (!hitA[i]) continue;
    while (!hitB[k]) k++;
    if (a[i] !== b[k]) swaps++;
    k++;
  }
  const m = matches;
  const jaro = (m / a.length + m / b.length + (m - swaps / 2) / m) / 3;
  let prefix = 0;
  while (prefix < 4 && a[prefix] !== undefined && a[prefix] === b[prefix]) prefix++;
  return jaro + prefix * 0.1 * (1 - jaro);
}

/**
 * Token-set similarity (matching.md §4): Jaro–Winkler over the normalized words, sorted, so word
 * order, case and punctuation don't count and "Beatles, The" reads the same as "The Beatles".
 */
export function similarity(a: string, b: string): number {
  const tokens = (s: string): string =>
    normalize(s)
      .split(/[^\p{L}\p{N}]+/u)
      .filter(Boolean)
      .sort()
      .join(' ');
  return jaroWinkler(tokens(a), tokens(b));
}
