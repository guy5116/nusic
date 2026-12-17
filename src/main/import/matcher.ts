// The matching engine (matching.md, phase-3 §3.2): an imported entry the library doesn't have
// becomes YouTube candidates, each scored on what both sides know, and the entry is classified
// `auto`, `review` or `not_found`. Pure: the search is injected (the downloads service runs
// yt-dlp under the rate budget and keeps `match_cache`), so the golden set replays offline.
import type { ImportItem } from '../../shared/playlist-import';
import { ok, type Result } from '../../shared/result';
import { channelName, cleanQuery, HINT, type Found } from '../downloads/candidates';
import { jaroWinkler, similarity, splitArtists } from '../library/text';
import { HARD_MARKERS, hasWords, parseTitle, titleKey, words } from './match';

/** matching.md §4. */
export const WEIGHTS = { title: 0.35, artist: 0.25, duration: 0.25, source: 0.1, album: 0.05 };
export type Component = keyof typeof WEIGHTS;
/** matching.md §5; settings `matching.autoThreshold` and `matching.reviewThreshold`. */
export interface Thresholds {
  auto: number;
  review: number;
}
export const THRESHOLDS: Thresholds = { auto: 0.86, review: 0.62 };
/** Candidates kept per entry: what the review screen offers on keys 1–5 (phase-3 §3.3). */
export const KEPT = 5;
const SEARCHES_MAX = 3;
const SOFT_PENALTY = 0.25;
const DISTRUST_MAX = 0.15;
/** A verified channel "matches" a source artist this closely (§4 source type). */
const SAME_ARTIST = 0.9;

export type Verdict = 'auto' | 'review' | 'not_found';

/** One component's value, its renormalized weight, and a short note for the review screen. */
export interface Part {
  c: Component;
  value: number;
  weight: number;
  /** title: none; artist: the name it matched; duration: "+3" seconds; source: its kind. */
  note: string | null;
}

/** Why a candidate scored what it did (`match_candidates.explain_json`). */
export interface Explain {
  parts: Part[];
  /**
   * Variant markers on one side only: a hard one rejects, any other costs 0.25. Other qualifiers
   * kept from brackets and dash parts ("Part 2", "Reprise") count as soft ones (ADR-162).
   */
  variants: { marker: string; side: 'source' | 'candidate' }[];
  /** What rejected it outright: `duration`, or a hard marker. */
  rejected: string | null;
  /** The signal that lets a high score through as `auto` (§5). */
  corroborated: 'duration' | 'isrc' | 'album' | null;
  /** The titles are in different scripts: title left out (§6). */
  scripts: boolean;
  distrust: number;
  /** The search that found it. */
  query: string;
}

export interface Scored {
  found: Found;
  score: number;
  explain: Explain;
}

/** The entry's side, taken apart once. */
export interface SourceSide {
  base: string;
  variants: string[];
  /** Bracket and dash segments that are neither noise nor markers. */
  kept: string[];
  artists: string[];
  durationS: number | null;
  album: string | null;
  scripts: Set<string>;
}

const SCRIPTS = [
  'Latin',
  'Cyrillic',
  'Greek',
  'Armenian',
  'Georgian',
  'Arabic',
  'Hebrew',
  'Han',
  'Hiragana',
  'Katakana',
  'Hangul',
  'Thai',
  'Devanagari',
].map((n) => [n, new RegExp(`\\p{Script=${n}}`, 'u')] as const);
const scriptsOf = (s: string): Set<string> =>
  new Set(SCRIPTS.filter(([, re]) => re.test(s)).map(([n]) => n));
/** Romanized against native script (§6): both written, nothing in common. */
const apart = (a: Set<string>, b: Set<string>): boolean =>
  a.size > 0 && b.size > 0 && ![...a].some((x) => b.has(x));

const credits = (names: readonly string[]): string[] =>
  names.flatMap((n) => splitArtists(n).map((c) => c.name));

export function sourceOf(item: ImportItem): SourceSide {
  const t = parseTitle(item.title);
  return {
    base: t.base,
    variants: t.variants,
    kept: t.kept,
    artists: [...credits(item.artists), ...t.featured],
    durationS: item.durationMs === null ? null : item.durationMs / 1000,
    album: item.album,
    scripts: scriptsOf(t.base),
  };
}

const compact = (s: string): string => words(s).replace(/ /gu, '');
/** Token-set similarity, or the names run together ("PaulMcCartney" from a VEVO channel). */
export const artistSimilarity = (a: string, b: string): number =>
  Math.max(similarity(a, b), jaroWinkler(compact(a), compact(b)));

/** §4: Δ ≤ 2 s → 1, ≤ 5 → 0.85, ≤ 10 → 0.5, ≤ 20 → 0.15; past 20 s a hard reject. */
const durationValue = (delta: number): number =>
  delta <= 2 ? 1 : delta <= 5 ? 0.85 : delta <= 10 ? 0.5 : delta <= 20 ? 0.15 : 0;

/** Channel trust (§4): nothing for one rejection, then 0.05 each, at most 0.15. */
export const distrustOf = (t: { accepted: number; rejected: number } | undefined): number =>
  t ? Math.min(DISTRUST_MAX, 0.05 * Math.max(0, t.rejected - t.accepted - 1)) : 0;

/**
 * One candidate's score (matching.md §4): each component 0–1, only those known on both sides,
 * weights scaled to sum to 1. Hard rejects score 0; a one-sided variant marker costs 0.25 and a
 * distrusted channel up to 0.15, never below 0. `album` is for a candidate that has one; search
 * results never do (ADR-012).
 */
export function score(
  src: SourceSide,
  f: Found & { album?: string | null },
  o: { isrcLed?: boolean; distrust?: number; query?: string } = {},
): Scored {
  const t = parseTitle(f.title, f.artTrack ? 'none' : src.artists);
  const names = [...(f.artTrack ? f.artists : f.channel ? [channelName(f.channel)] : [])];
  names.push(...t.featured);
  const parts: Part[] = [];
  const add = (c: Component, value: number | null, note: string | null = null): void => {
    if (value !== null) parts.push({ c, value, weight: WEIGHTS[c], note });
  };

  const scripts = apart(src.scripts, scriptsOf(t.base));
  // Each note says what was compared, for the review screen (§4).
  add('title', scripts ? null : similarity(src.base, t.base), t.base);

  if (src.artists.length > 0 && (names.length > 0 || f.tail)) {
    let best = 0;
    let who: string | null = null;
    for (const s of src.artists) {
      // The art track's last credit runs into the album name: compared by prefix (§2 step 5).
      if (f.tail && words(s) !== '' && `${words(f.tail)} `.startsWith(`${words(s)} `)) {
        best = 1;
        who = s;
      }
      for (const n of names) {
        const v = artistSimilarity(s, n);
        if (v > best) [best, who] = [v, n];
      }
    }
    add('artist', best, who);
  }

  const delta = src.durationS !== null && f.durationS !== null ? f.durationS - src.durationS : null;
  const gap = delta === null ? null : Math.abs(delta);
  add(
    'duration',
    gap === null ? null : durationValue(gap),
    delta === null ? null : `${delta >= 0 ? '+' : ''}${String(Math.round(delta))}`,
  );

  const channel = f.channel ? channelName(f.channel) : '';
  const own =
    f.verified &&
    channel !== '' &&
    src.artists.some((s) => artistSimilarity(s, channel) >= SAME_ARTIST);
  add(
    'source',
    f.artTrack ? 1 : own ? 0.7 : 0.3,
    f.artTrack ? 'art-track' : own ? 'verified' : 'other',
  );

  const album = src.album && f.album ? similarity(src.album, f.album) : null;
  add('album', album, f.album ?? null);

  const total = parts.reduce((n, p) => n + p.weight, 0);
  for (const p of parts) p.weight /= total;
  let value = parts.reduce((n, p) => n + p.weight * p.value, 0);

  // Qualifiers: kept segments without a marker ("Part 2"); a marker's segment is its marker.
  const plain = (kept: string[], markers: string[]): string[] =>
    kept.filter((k) => !markers.some((m) => hasWords(k, m)));
  const mine = plain(src.kept, src.variants);
  const theirs = plain(t.kept, t.variants);
  const variants = [
    ...src.variants
      .filter((m) => !t.variants.includes(m))
      .map((m) => ({ marker: m, side: 'source' as const })),
    ...t.variants
      .filter((m) => !src.variants.includes(m))
      .map((m) => ({ marker: m, side: 'candidate' as const })),
    ...mine.filter((k) => !theirs.includes(k)).map((k) => ({ marker: k, side: 'source' as const })),
    ...theirs
      .filter((k) => !mine.includes(k))
      .map((k) => ({ marker: k, side: 'candidate' as const })),
  ];
  const hard = variants.find((v) => HARD_MARKERS.includes(v.marker));
  const rejected = gap !== null && gap > 20 ? 'duration' : (hard?.marker ?? null);
  if (variants.length > 0) value -= SOFT_PENALTY;
  const distrust = o.distrust ?? 0;
  value -= distrust;

  // A candidate whose artist can't be read is never accepted on title and length alone (ADR-162).
  const unread = src.artists.length > 0 && !parts.some((p) => p.c === 'artist');
  const corroborated = unread
    ? null
    : gap !== null && gap <= 5
      ? 'duration'
      : scripts
        ? null // §6: only the length vouches for a title it can't read
        : o.isrcLed
          ? 'isrc'
          : album !== null && album >= 0.9
            ? 'album'
            : null;
  return {
    found: f,
    score: rejected ? 0 : Math.min(1, Math.max(0, value)),
    explain: { parts, variants, rejected, corroborated, scripts, distrust, query: o.query ?? '' },
  };
}

/** matching.md §5. */
export function classify(s: Scored | undefined, t: Thresholds): Verdict {
  if (!s || s.explain.rejected) return 'not_found';
  if (s.score >= t.auto && s.explain.corroborated) return 'auto';
  return s.score >= t.review ? 'review' : 'not_found';
}

const RANK: Record<Verdict, number> = { auto: 0, review: 1, not_found: 2 };
/** Best first: what would be accepted, then the score, then the order YouTube gave. */
export const ranked = (pool: Iterable<Scored>, t: Thresholds): Scored[] =>
  [...pool]
    .map((s, i) => ({ s, i, v: RANK[classify(s, t)] }))
    .sort((a, b) => a.v - b.v || b.s.score - a.s.score || a.i - b.i)
    .map((x) => x.s);

export type QueryKind = 'isrc' | 'hinted' | 'artists' | 'album';
export interface Query {
  kind: QueryKind;
  text: string;
}

/**
 * matching.md §3: Q0 the quoted ISRC, Q1 primary artist + title + the art-track hint (ADR-012),
 * Q2 title + every artist, Q3 title + album. The title is the one the library check compares:
 * noise and featured artists out, versions in. `hint: false` is golden:eval's comparison.
 */
export function queriesFor(item: ImportItem, hint = true): Query[] {
  const title = titleKey(item.title).key;
  const named = credits(item.artists);
  const all = [...named, ...parseTitle(item.title).featured];
  const qs: Query[] = [];
  if (item.isrc) qs.push({ kind: 'isrc', text: `"${item.isrc}"` });
  qs.push({ kind: 'hinted', text: `${named[0] ?? ''} ${title}${hint ? ` ${HINT}` : ''}` });
  qs.push({ kind: 'artists', text: `${title} ${all.join(' ')}` });
  if (item.album) qs.push({ kind: 'album', text: `${title} ${item.album}` });
  return qs.map((q) => ({ ...q, text: cleanQuery(q.text) })).filter((q) => q.text !== '');
}

export interface Outcome {
  verdict: Verdict;
  /** The best KEPT, best first. */
  candidates: Scored[];
  /** Searches asked for, cached or not. */
  searches: number;
}

export interface MatchOptions {
  thresholds: Thresholds;
  /** Q1 with the art-track hint (default) or without. */
  hint?: boolean;
  /** Channel trust's penalty for a channel ID. */
  distrust?: (channelId: string | null) => number;
}

/**
 * One entry through matching.md §1 steps 2–5: queries in order, each candidate scored once,
 * stopping at the first search with a candidate at or above the auto threshold, at most three
 * searches. Q2 runs only when nothing so far reaches review, Q3 only after Q2 failed too.
 */
export async function matchItem(
  item: ImportItem,
  search: (query: string) => Promise<Result<Found[]>>,
  o: MatchOptions,
): Promise<Result<Outcome>> {
  const src = sourceOf(item);
  // A title alone is not searched (ADR-160): nothing to tell two artists' songs apart.
  if (src.artists.length === 0) return ok({ verdict: 'not_found', candidates: [], searches: 0 });
  const pool = new Map<string, Scored>();
  const best = (): number => Math.max(0, ...[...pool.values()].map((s) => s.score));
  let searches = 0;
  for (const q of queriesFor(item, o.hint)) {
    if (searches === SEARCHES_MAX) break;
    if ((q.kind === 'artists' || q.kind === 'album') && best() >= o.thresholds.review) break;
    const r = await search(q.text);
    if (!r.ok) return r;
    searches++;
    for (const f of r.value) {
      if (pool.has(f.id)) continue; // first found wins: an ISRC-led hit stays one
      pool.set(
        f.id,
        score(src, f, {
          isrcLed: q.kind === 'isrc',
          distrust: o.distrust?.(f.channelId) ?? 0,
          query: q.text,
        }),
      );
    }
    if (best() >= o.thresholds.auto) break;
  }
  const candidates = ranked(pool.values(), o.thresholds);
  return ok({
    verdict: classify(candidates[0], o.thresholds),
    candidates: candidates.slice(0, KEPT),
    searches,
  });
}
