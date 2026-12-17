// Lyrics (phase-4 §4.7): the one shape every source becomes, the LRC reader and writer, and which
// source wins. Lyrics come from files and the network, so they are untrusted: read with limits,
// and shown as text, never HTML (security.md threat 1).
import { z } from 'zod';
import { tagText } from './sanitize';

export const LYRICS_MAX_LINES = 1000;
/** Code points a line keeps. */
export const LYRICS_MAX_LINE = 500;
/** An .lrc file or a fetched text is cut here before it is read. */
export const LRC_MAX_CHARS = 256 * 1024;
/** LRC's own ceiling, 999:59.99. */
export const LRC_MAX_MS = 999 * 60_000 + 59_990;

export const LyricLineSchema = z.object({
  /** Where the line starts; null in unsynced lyrics. */
  ms: z.number().int().min(0).max(LRC_MAX_MS).nullable(),
  // Twice the cap: the cap counts code points, zod counts UTF-16 units.
  text: z.string().max(LYRICS_MAX_LINE * 2),
});
export type LyricLine = z.output<typeof LyricLineSchema>;

/** Synced lyrics time every line, in order; unsynced ones time none. */
export const LyricsSchema = z
  .object({
    synced: z.boolean(),
    lines: z.array(LyricLineSchema).min(1).max(LYRICS_MAX_LINES),
  })
  .refine(({ synced, lines }) =>
    lines.every((l, i) =>
      synced ? l.ms !== null && (i === 0 || l.ms >= (lines[i - 1]?.ms ?? 0)) : l.ms === null,
    ),
  );
export type Lyrics = z.output<typeof LyricsSchema>;

/**
 * Where lyrics come from: made in the tap-to-sync editor (`user`), the file's tags (`tag`), an
 * .lrc next to it (`lrc`), or LRCLIB (`lrclib`).
 */
export const LYRICS_SOURCES = ['user', 'tag', 'lrc', 'lrclib'] as const;
export const LyricsSourceSchema = z.enum(LYRICS_SOURCES);
export type LyricsSource = z.output<typeof LyricsSourceSchema>;

const clean = (s: string): string => tagText(s, LYRICS_MAX_LINE);
const hasWords = (lines: readonly LyricLine[]): boolean => lines.some((l) => l.text !== '');

/** Unsynced lyrics from plain text: lines trimmed, one blank line between stanzas at most. */
export function plainLyrics(text: string): Lyrics | null {
  const lines: LyricLine[] = [];
  for (const raw of text.slice(0, LRC_MAX_CHARS).split(/\r\n?|\n/)) {
    const line = clean(raw);
    if (line === '' && (lines.length === 0 || lines.at(-1)?.text === '')) continue;
    lines.push({ ms: null, text: line });
    if (lines.length === LYRICS_MAX_LINES) break;
  }
  while (lines.at(-1)?.text === '') lines.pop();
  return hasWords(lines) ? { synced: false, lines } : null;
}

const TIME = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
/** One or more time tags at the start of a line, then its text. */
const TIMED = /^((?:\[\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?\]\s*)+)(.*)$/;
/** Enhanced LRC's word times, `<mm:ss.xx>`: Phase 7 reads them, 4.7 drops them. */
const WORD_TIME = /<\d{1,3}:\d{1,2}(?:[.:]\d{1,3})?>/g;
/** `[ar:…]`, `[offset:+100]` and the other ID tags; not lyrics. */
const ID_TAG = /^\[[a-z#]{1,10}:[^\]]*\]$/i;
const OFFSET = /^\[offset:\s*([+-]?\d{1,7})\s*\]$/i;

/**
 * LRC text as lyrics (synced when any line has a time tag, else unsynced), or null when it holds
 * no words. A line with several time tags repeats at each. Lines without a time in synced lyrics,
 * and ID tags, are dropped; `[offset:]` applies (positive shows lines sooner). Linear in the
 * input, which is cut at LRC_MAX_CHARS.
 */
export function parseLrc(input: string): Lyrics | null {
  const text = input.slice(0, LRC_MAX_CHARS).replace(/^\uFEFF/, '');
  const timed: { ms: number; text: string }[] = [];
  const plain: string[] = [];
  let offset = 0;
  for (const raw of text.split(/\r\n?|\n/)) {
    const line = raw.trim();
    const m = TIMED.exec(line);
    if (m) {
      const words = (m[2] ?? '').replace(WORD_TIME, '');
      for (const t of (m[1] ?? '').matchAll(TIME)) {
        if (timed.length === LYRICS_MAX_LINES) break;
        const frac = t[3] ?? '';
        const ms =
          (Number(t[1]) * 60 + Number(t[2])) * 1000 + (frac ? Number(frac.padEnd(3, '0')) : 0);
        timed.push({ ms, text: words });
      }
      continue;
    }
    const o = OFFSET.exec(line);
    if (o) offset = Number(o[1]);
    else if (!ID_TAG.test(line)) plain.push(line);
  }
  return timed.length > 0
    ? timedLyrics(timed.map((l) => ({ ms: l.ms - offset, text: l.text })))
    : plainLyrics(plain.join('\n'));
}

/** Synced lyrics from timed lines: cleaned, clamped, in time order, within the limits. */
export function timedLyrics(timed: readonly { ms: number; text: string }[]): Lyrics | null {
  const lines = timed
    .slice(0, LYRICS_MAX_LINES)
    .map((l) => ({
      ms: Number.isFinite(l.ms) ? Math.min(LRC_MAX_MS, Math.max(0, Math.round(l.ms))) : 0,
      text: clean(l.text),
    }))
    .sort((a, b) => a.ms - b.ms); // stable: equal times keep their order
  return hasWords(lines) ? { synced: true, lines } : null;
}

/** Lyrics from elsewhere (the renderer) cleaned as file lyrics are: controls out, limits kept. */
export const cleanLyrics = (l: Lyrics): Lyrics | null =>
  l.synced
    ? timedLyrics(l.lines.map((x) => ({ ms: x.ms ?? 0, text: x.text })))
    : plainLyrics(l.lines.map((x) => x.text).join('\n'));

/** `mm:ss.xx`, LRC's usual time tag. */
export function lrcTime(ms: number): string {
  const cs = Math.round(Math.min(Math.max(ms, 0), LRC_MAX_MS) / 10);
  const mm = String(Math.floor(cs / 6000)).padStart(2, '0');
  const ss = String(Math.floor(cs / 100) % 60).padStart(2, '0');
  return `${mm}:${ss}.${String(cs % 100).padStart(2, '0')}`;
}

/** LRC text: a time tag per line when synced, plain lines when not. */
export function toLrc(lyrics: Lyrics): string {
  return `${lyrics.lines
    .map((l) => (l.ms === null ? l.text : `[${lrcTime(l.ms)}]${l.text}`))
    .join('\n')}\n`;
}

/** The words, for the search index. */
export const lyricsText = (lyrics: Lyrics): string =>
  lyrics.lines
    .map((l) => l.text)
    .filter((s) => s !== '')
    .join('\n');

/**
 * Which lyrics a track shows (ADR-280): the user's own first, then synced lyrics before unsynced,
 * each in the spec's order of sources: tags, .lrc, LRCLIB.
 */
export function pickLyrics<T extends { source: LyricsSource; lyrics: Lyrics }>(
  found: readonly T[],
): T | null {
  const rank = (x: T): number =>
    x.source === 'user' ? 0 : (x.lyrics.synced ? 0 : 10) + LYRICS_SOURCES.indexOf(x.source);
  return found.toSorted((a, b) => rank(a) - rank(b))[0] ?? null;
}

/** The line playing at `ms`: the last that started at or before it, or -1 before the first. */
export function activeLine(lines: readonly LyricLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if ((lines[mid]?.ms ?? Infinity) <= ms) {
      found = mid;
      lo = mid + 1;
    } else hi = mid - 1;
  }
  return found;
}

/** What the lyrics panel shows for a song (`lyrics.get`). */
export const LyricsViewSchema = z.object({
  trackId: z.number().int().positive(),
  lyrics: LyricsSchema.nullable(),
  source: LyricsSourceSchema.nullable(),
  /** `off`: LRCLIB isn't turned on; `offline`: offline mode. */
  online: z.enum(['on', 'off', 'offline']),
  /** An LRCLIB lookup for this song is running; `lyrics.changed` follows. */
  looking: z.boolean(),
  /** The last lookup this session couldn't reach LRCLIB. */
  failed: z.boolean(),
});
export type LyricsView = z.output<typeof LyricsViewSchema>;
