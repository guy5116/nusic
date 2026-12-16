// The palette's fuzzy matcher (phase-5 §5.2, ADR-326). Each word of the query must appear in the
// text in order, letters not necessarily adjacent; case and accents are ignored. A match scores
// higher when it is contiguous, starts a word, or starts the text.

export interface FuzzyMatch {
  score: number;
  /** Matched characters, as indices into `Array.from(text)` (code points), ascending. */
  positions: number[];
}

/** One code point folded: lowercase, accents dropped. */
const fold = (ch: string): string => ch.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();
const isWordChar = (ch: string | undefined): boolean =>
  ch !== undefined && /[\p{L}\p{N}]/u.test(ch);

/** Where each word starts: after a non-word character, or a lower-to-upper case change. */
function wordStarts(chars: readonly string[]): boolean[] {
  return chars.map((ch, i) => {
    const prev = chars[i - 1];
    if (!isWordChar(ch)) return false;
    if (!isWordChar(prev)) return true;
    return prev !== undefined && prev === prev.toLowerCase() && ch !== ch.toLowerCase();
  });
}

function matchWord(
  word: string,
  folded: readonly string[],
  starts: readonly boolean[],
): FuzzyMatch | null {
  const q = Array.from(word);
  if (q.length === 0) return { score: 0, positions: [] };
  // A contiguous run wins outright; the best one starts a word, the earlier the better.
  const text = folded.join('');
  if (folded.every((c) => c.length === 1)) {
    let best: FuzzyMatch | null = null;
    for (let at = text.indexOf(word); at >= 0; at = text.indexOf(word, at + 1)) {
      const score =
        100 +
        (starts[at] ? 40 : 0) +
        (at === 0 ? 20 : 0) +
        (10 * q.length) / folded.length -
        at * 0.1;
      if (!best || score > best.score)
        best = { score, positions: Array.from({ length: q.length }, (_, i) => at + i) };
    }
    if (best) return best;
  }
  // Otherwise the shortest window that holds the letters in order: found right to left from the
  // first complete match, then filled left to right.
  let qi = 0;
  let end = -1;
  for (let i = 0; i < folded.length; i++)
    if (folded[i] === q[qi] && ++qi === q.length) {
      end = i;
      break;
    }
  if (end < 0) return null;
  let start = end;
  for (let i = end, k = q.length - 1; i >= 0; i--)
    if (folded[i] === q[k] && --k < 0) {
      start = i;
      break;
    }
  const positions: number[] = [];
  qi = 0;
  for (let i = start; i <= end && qi < q.length; i++) {
    if (folded[i] !== q[qi]) continue;
    positions.push(i);
    qi++;
  }
  let score = 0;
  positions.forEach((p, i) => {
    const prev = positions[i - 1];
    score += 1;
    if (starts[p]) score += 8;
    if (prev !== undefined && p === prev + 1) score += 5;
    else if (prev !== undefined) score -= Math.min(3, (p - prev - 1) * 0.5);
  });
  return { score: score - start * 0.05, positions };
}

/** Null when some word of the query doesn't match. An empty query matches everything with 0. */
export function fuzzy(query: string, text: string): FuzzyMatch | null {
  const chars = Array.from(text);
  const folded = chars.map(fold);
  const starts = wordStarts(chars);
  const words = fold(query).split(/\s+/).filter(Boolean);
  let score = 0;
  const positions = new Set<number>();
  for (const w of words) {
    const m = matchWord(w, folded, starts);
    if (!m) return null;
    score += m.score;
    for (const p of m.positions) positions.add(p);
  }
  return { score, positions: [...positions].sort((a, b) => a - b) };
}

/** Every word of the query appears as it is in the text, case and accents aside. */
export function contains(query: string, text: string): boolean {
  const folded = Array.from(text).map(fold).join('');
  return fold(query)
    .split(/\s+/)
    .every((w) => folded.includes(w));
}
