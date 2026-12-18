// Listening-history files (phase-3 §3.7, ADR-451, ADR-452): Spotify's extended streaming history,
// its basic streaming history, and ListenBrainz's export. They run in the parser utility
// (src/utility/parser.ts), never in main (CLAUDE.md: untrusted bytes are never decoded in main);
// main checks the answer with zod. Field names as Spotify's "Understanding your data" page and
// ListenBrainz's export code describe them; unknown fields are ignored, and a row that doesn't
// read is counted as left out, not fatal.
import { z } from 'zod';
import {
  HISTORY_FILE_MAX,
  LISTEN_MIN_MS,
  PLAY_MIN_MS,
  type HistoryFile,
  type HistoryPlay,
} from '../../shared/history';
import { MBID } from '../../shared/playlist-import';
import { tagText } from '../../shared/sanitize';
import { isrcOf, readText, type ParseError } from '../import/formats';

export type HistoryResult = { ok: true; value: HistoryFile } | { ok: false; error: ParseError };

const DAY_MS = 86_400_000;
const nullish = <T extends z.ZodType>(s: T) => s.nullable().optional().catch(null);
const text = (s: unknown): string => (typeof s === 'string' ? tagText(s) : '');
const mbidOf = (s: unknown): string | null => {
  const v = typeof s === 'string' ? s.toLowerCase() : '';
  return MBID.test(v) ? v : null;
};
/** A length in ms, if it is one (under a day). */
const msOf = (n: unknown): number | null =>
  typeof n === 'number' && Number.isFinite(n) && n >= 0 && n < DAY_MS ? Math.round(n) : null;

/** A play, unless it has no title or a time that can't be (before 1970, or later than tomorrow). */
function play(p: Omit<HistoryPlay, 'artists'> & { artist: string }): HistoryPlay | null {
  if (!p.title || !Number.isFinite(p.at) || p.at < 0 || p.at > Date.now() + DAY_MS) return null;
  const { artist, ...rest } = p;
  return { ...rest, artists: artist ? [artist] : [] };
}

// Spotify's extended streaming history (Streaming_History_Audio_*.json): `ts` is when the stream
// ended, in UTC; podcast episodes, audiobooks and videos have no track name.
const SpotifyRow = z.object({
  ts: z.string(),
  ms_played: z.number(),
  master_metadata_track_name: nullish(z.string()),
  master_metadata_album_artist_name: nullish(z.string()),
  master_metadata_album_album_name: nullish(z.string()),
  reason_end: nullish(z.string()),
  skipped: nullish(z.boolean()),
});

function spotifyRow(raw: unknown): HistoryPlay | null {
  const r = SpotifyRow.safeParse(raw);
  const ms = r.success ? msOf(r.data.ms_played) : null;
  if (!r.success || ms === null || ms < LISTEN_MIN_MS) return null;
  const d = r.data;
  const completed = ms >= PLAY_MIN_MS || d.reason_end === 'trackdone';
  return play({
    at: Date.parse(d.ts) - ms,
    ms,
    completed,
    skipped: !completed && (d.skipped === true || d.reason_end === 'fwdbtn'),
    title: text(d.master_metadata_track_name),
    artist: text(d.master_metadata_album_artist_name),
    album: text(d.master_metadata_album_album_name) || null,
    isrc: null,
    mbid: null,
  });
}

// The basic streaming history in the account data (StreamingHistory_music_*.json, older
// StreamingHistory*.json): `endTime` is "YYYY-MM-DD HH:mm" in UTC, so starts are to the minute.
const BasicRow = z.object({
  endTime: z.string().regex(/^\d{4}-\d\d-\d\d \d\d:\d\d$/u),
  msPlayed: z.number(),
  trackName: nullish(z.string()),
  artistName: nullish(z.string()),
});

function basicRow(raw: unknown): HistoryPlay | null {
  const r = BasicRow.safeParse(raw);
  const ms = r.success ? msOf(r.data.msPlayed) : null;
  if (!r.success || ms === null || ms < LISTEN_MIN_MS) return null;
  return play({
    at: Date.parse(`${r.data.endTime.replace(' ', 'T')}Z`) - ms,
    ms,
    completed: ms >= PLAY_MIN_MS,
    skipped: false,
    title: text(r.data.trackName),
    artist: text(r.data.artistName),
    album: null,
    isrc: null,
    mbid: null,
  });
}

// ListenBrainz's export (listens/<year>/<month>.jsonl, one listen a line), or a JSON array of
// listens as its API returns them. `listened_at` is in seconds (a float in the export). A listen
// says how long the song is, not how long it played: it is taken as a whole play (ADR-453).
const LbRow = z.object({
  listened_at: z.number(),
  track_metadata: z.object({
    artist_name: nullish(z.string()),
    track_name: nullish(z.string()),
    release_name: nullish(z.string()),
    additional_info: nullish(
      z.object({
        duration_ms: nullish(z.number()),
        duration: nullish(z.number()),
        recording_mbid: nullish(z.string()),
        isrc: nullish(z.string()),
      }),
    ),
    mbid_mapping: nullish(z.object({ recording_mbid: nullish(z.string()) })),
  }),
});

function listenRow(raw: unknown): HistoryPlay | null {
  const r = LbRow.safeParse(raw);
  if (!r.success) return null;
  const m = r.data.track_metadata;
  const info = m.additional_info;
  const seconds = info?.duration;
  return play({
    at: Math.round(r.data.listened_at * 1000),
    ms: msOf(info?.duration_ms) ?? msOf(typeof seconds === 'number' ? seconds * 1000 : null) ?? 0,
    completed: true,
    skipped: false,
    title: text(m.track_name),
    artist: text(m.artist_name),
    album: text(m.release_name) || null,
    isrc: isrcOf(info?.isrc),
    mbid: mbidOf(m.mbid_mapping?.recording_mbid) ?? mbidOf(info?.recording_mbid),
  });
}

const FORMATS = [
  { format: 'spotify', keys: ['ts', 'ms_played'], row: spotifyRow },
  { format: 'spotify-basic', keys: ['endTime', 'msPlayed'], row: basicRow },
  { format: 'listenbrainz', keys: ['listened_at', 'track_metadata'], row: listenRow },
] as const;

const parseJson = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
};

/** A JSON array of rows, or JSON Lines; null when the text is neither. */
function rowsOf(src: string): unknown[] | null {
  const whole = parseJson(src);
  if (Array.isArray(whole)) return whole as unknown[];
  if (!/^\s*\{/u.test(src)) return null;
  const rows: unknown[] = [];
  for (const line of src.split(/\r?\n/u)) {
    if (line.trim() === '') continue;
    const row = parseJson(line);
    if (row === undefined) return null;
    rows.push(row);
  }
  return rows;
}

/** A history file's plays, or why it isn't one: the format is the first row's keys'. */
export function parseHistory(src: string): HistoryResult {
  if (src.trim() === '') return { ok: false, error: 'IMPORT_FILE_EMPTY' };
  const rows = rowsOf(src);
  if (!rows) return { ok: false, error: 'IMPORT_FILE_UNSUPPORTED' };
  if (rows.length === 0) return { ok: false, error: 'IMPORT_FILE_EMPTY' };
  const first = rows.find((r): r is object => r !== null && typeof r === 'object');
  const f = FORMATS.find((x) => x.keys.every((k) => first !== undefined && k in first));
  if (!f) return { ok: false, error: 'IMPORT_FILE_UNSUPPORTED' };
  const plays: HistoryPlay[] = [];
  let skipped = 0;
  for (const raw of rows) {
    const p = f.row(raw);
    if (p && plays.length < HISTORY_FILE_MAX) plays.push(p);
    else skipped++;
  }
  return { ok: true, value: { format: f.format, plays, skipped } };
}

/** The parser utility's work for one history file: read it (at most 32 MiB) and parse it. */
export async function runHistoryJob(path: string): Promise<HistoryResult> {
  const r = await readText(path);
  return 'error' in r ? { ok: false, error: r.error } : parseHistory(r.text);
}
