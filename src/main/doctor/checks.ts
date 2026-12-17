// The Library Doctor's checks (phase-4 §4.8): each one a read of the library, never of a file.
// What they read was measured elsewhere: missing files by the scanner, audio hashes and seek
// headers by the prober (ADR-291), clipping and the high band by the analyzer (ADR-292), cover
// sizes by the tasks window. Findings someone set aside (ADR-296) are left out.
import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  CLIPS_PER_MINUTE,
  DOCTOR_CHECKS,
  FINDING_SONGS,
  FINDINGS_LISTED,
  HF_EMPTY_DB,
  HIGH_BITRATE,
  LOW_ART_PX,
  type CheckId,
  type DoctorSong,
  type DoctorSummary,
  type Finding,
} from '../../shared/doctor';
import type { TagEdit } from '../../shared/tag-edit';
import { artistKeys, titleKey } from '../import/match';
import { taggable } from '../tags/tag-writer';

const PRESENT = `t.missing_since IS NULL AND t.scan_error IS NULL AND EXISTS
  (SELECT 1 FROM library_roots r WHERE r.id = t.root_id AND r.removed_at IS NULL)`;
const LOSSLESS = `(lower(coalesce(t.codec, '')) GLOB '*flac*' OR lower(coalesce(t.codec, ''))
  GLOB '*pcm*' OR lower(coalesce(t.codec, '')) GLOB '*alac*')`;
/** Two copies of a song this close in length may be the same recording (matching.md's ±3 s). */
const SIMILAR_MS = 3000;
const VARIOUS = 'Various Artists';
/** The hash of no bytes: files with no audio in them aren't copies of each other. */
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';

/** One finding before its songs are read: its key, its songs' IDs (first: the one to keep). */
interface Raw {
  key: string;
  ids: number[];
  value: number | null;
  choices?: string[];
  edits?: TagEdit[];
}

const groupKey = (...parts: (string | number)[]): string =>
  createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 40);
const ids = (json: string): number[] => JSON.parse(json) as number[];

/** "03 - Artist - Title" → the artist and title a file name gives, or null without an artist. */
export function fromFileName(rel: string): { artist: string; title: string } | null {
  const stem = rel.slice(rel.lastIndexOf('/') + 1).replace(/\.[^.]+$/, '');
  const parts = stem
    .replace(/^\d{1,3}(?:\s*[-._]\s*|\s+)/, '')
    .split(' - ')
    .map((s) => s.replace(/_/g, ' ').trim());
  const [artist, ...rest] = parts;
  const title = rest.join(' - ');
  return artist && title ? { artist, title } : null;
}

export function createChecks(db: Database.Database) {
  const all = <T>(sql: string, ...params: unknown[]): T[] => db.prepare(sql).all(...params) as T[];
  const bestCover = db.prepare(`SELECT c.hash, min(c.width, c.height) AS side FROM tracks t
    JOIN covers c ON c.hash = t.cover_hash
    WHERE t.album_id = ? AND c.state = 'ready' ORDER BY side DESC LIMIT 1`);
  // In the order of the album's song list (disc, track, ID), as the preview shows them.
  const coverless = db.prepare(`SELECT t.id, t.rel_path AS rel
    FROM json_each(?) j JOIN tracks t ON t.id = j.value
    WHERE t.cover_hash IS NOT ? ORDER BY j.key`);

  const finders: Record<CheckId, () => Raw[]> = {
    missing: () =>
      all<{ id: number; at: number }>(`SELECT t.id, t.missing_since AS at FROM tracks t
        JOIN library_roots r ON r.id = t.root_id
        WHERE t.missing_since IS NOT NULL AND r.removed_at IS NULL
        ORDER BY t.missing_since DESC, t.id`).map((r) => ({
        key: String(r.id),
        ids: [r.id],
        value: r.at,
      })),

    // The copy to keep comes first: the most played, then the oldest (ADR-297).
    duplicates: () =>
      all<{ hash: string; ids: string }>(`SELECT t.audio_hash AS hash,
          json_group_array(t.id ORDER BY t.play_count DESC, t.id) AS ids
        FROM tracks t WHERE ${PRESENT} AND t.audio_hash IS NOT NULL AND t.probed_mtime = t.mtime_ms
          AND t.audio_hash <> '${EMPTY_SHA256}'
        GROUP BY t.audio_hash HAVING count(*) > 1 ORDER BY count(*) DESC, min(t.id)`).map((r) => ({
        key: r.hash,
        ids: ids(r.ids),
        value: null,
      })),

    // Same title and artists, lengths within 3 s, not all one audio hash (ADR-297).
    similar: () => {
      const rows = all<{
        id: number;
        title: string;
        artists: string | null;
        ms: number | null;
        hash: string | null;
        lossless: number;
        bitrate: number | null;
        plays: number;
      }>(`SELECT t.id, t.title, t.duration_ms AS ms, t.audio_hash AS hash,
          ${LOSSLESS} AS lossless, t.bitrate, t.play_count AS plays,
          (SELECT json_group_array(a.name ORDER BY ta.position) FROM track_artists ta
            JOIN artists a ON a.id = ta.artist_id
            WHERE ta.track_id = t.id AND ta.role = 'primary') AS artists
        FROM tracks t WHERE ${PRESENT} AND t.duration_ms IS NOT NULL`);
      const byName = new Map<string, typeof rows>();
      for (const r of rows) {
        const who = artistKeys(JSON.parse(r.artists ?? '[]') as string[])
          .sort()
          .join(',');
        const name = titleKey(r.title).key;
        if (!who || !name) continue;
        const k = `${name}\u0000${who}`;
        byName.set(k, [...(byName.get(k) ?? []), r]);
      }
      const out: Raw[] = [];
      for (const group of byName.values()) {
        if (group.length < 2) continue;
        group.sort((a, b) => (a.ms ?? 0) - (b.ms ?? 0));
        let run: typeof rows = [];
        const flush = (): void => {
          const hashes = new Set(run.map((r) => r.hash));
          if (run.length > 1 && !(hashes.size === 1 && !hashes.has(null))) {
            run.sort(
              (a, b) =>
                b.lossless - a.lossless ||
                (b.bitrate ?? 0) - (a.bitrate ?? 0) ||
                b.plays - a.plays ||
                a.id - b.id,
            );
            const sorted = run.map((r) => r.id);
            out.push({
              key: groupKey(...[...sorted].sort((a, b) => a - b)),
              ids: sorted,
              value: null,
            });
          }
          run = [];
        };
        for (const r of group) {
          const last = run.at(-1);
          if (last && (r.ms ?? 0) - (last.ms ?? 0) > SIMILAR_MS) flush();
          run.push(r);
        }
        flush();
      }
      return out;
    },

    // An album whose cover is missing, unreadable or small. The fix embeds the album's largest
    // cover where a track has a better one; none in the library: nothing to embed (ADR-294).
    art: () =>
      all<{ album: number; identity: string; side: number | null; ids: string }>(`SELECT
          al.id AS album, al.identity_key AS identity,
          CASE WHEN c.state = 'ready' THEN min(c.width, c.height) END AS side,
          (SELECT json_group_array(t.id ORDER BY t.disc_no, t.track_no, t.id) FROM tracks t
            WHERE t.album_id = al.id AND ${PRESENT}) AS ids
        FROM albums al LEFT JOIN covers c ON c.hash = al.cover_hash
        WHERE EXISTS (SELECT 1 FROM tracks t WHERE t.album_id = al.id AND ${PRESENT})
          AND (al.cover_hash IS NULL OR c.state = 'failed'
            OR (c.state = 'ready' AND min(c.width, c.height) < ${String(LOW_ART_PX)}))
        ORDER BY al.sort_key, al.id`).map((r) => {
        const best = bestCover.get(r.album) as { hash: string; side: number } | undefined;
        const songs = ids(r.ids);
        // Only formats the tag editor writes (ADR-294).
        const edits: TagEdit[] =
          best && best.side > (r.side ?? 0)
            ? (coverless.all(r.ids, best.hash) as { id: number; rel: string }[])
                .filter((t) => taggable(t.rel) !== null)
                .map((t) => ({ trackId: t.id, set: {}, rename: null, cover: best.hash }))
            : [];
        return { key: groupKey('album', r.identity), ids: songs, value: r.side, edits };
      }),

    // One folder, one album title, more than one album artist: the album is split (ADR-297).
    albumArtist: () =>
      all<{ root: number; dir: string; title: string; ids: string; names: string }>(`SELECT
          t.root_id AS root, t.dir, al.title_norm AS title,
          json_group_array(t.id ORDER BY t.disc_no, t.track_no, t.id) AS ids,
          json_group_array(coalesce(aa.name, '')) AS names
        FROM tracks t JOIN albums al ON al.id = t.album_id
          LEFT JOIN artists aa ON aa.id = al.album_artist_id
        WHERE ${PRESENT} AND al.title_norm != ''
        GROUP BY t.root_id, t.dir, al.title_norm
        HAVING count(DISTINCT coalesce(al.album_artist_id, 0)) > 1
        ORDER BY t.dir, al.title_norm`).map((r) => {
        const count = new Map<string, number>();
        for (const n of JSON.parse(r.names) as string[])
          if (n) count.set(n, (count.get(n) ?? 0) + 1);
        const choices = [...count].sort((a, b) => b[1] - a[1]).map(([n]) => n);
        // Three or more names: a compilation more likely than a typo.
        if (choices.length > 2 && !choices.includes(VARIOUS)) choices.unshift(VARIOUS);
        return {
          key: groupKey(r.root, r.dir, r.title),
          ids: ids(r.ids),
          value: count.size,
          choices: choices.slice(0, 50),
        };
      }),

    // Good on paper, nothing above 19.5 kHz: likely a lossy source (ADR-292).
    transcode: () =>
      all<{ id: number; hf: number }>(`SELECT t.id, t.hf_db AS hf FROM tracks t
        WHERE ${PRESENT} AND t.hf_db < ${String(HF_EMPTY_DB)}
          AND (t.bitrate >= ${String(HIGH_BITRATE)} OR ${LOSSLESS})
        ORDER BY t.hf_db, t.id`).map((r) => ({ key: String(r.id), ids: [r.id], value: r.hf })),

    clipping: () =>
      all<{ id: number; rate: number }>(`SELECT t.id,
          round(t.clip_count * 60000.0 / t.duration_ms) AS rate FROM tracks t
        WHERE ${PRESENT} AND t.duration_ms > 0
          AND t.clip_count * 60000.0 / t.duration_ms >= ${String(CLIPS_PER_MINUTE)}
        ORDER BY rate DESC, t.id`).map((r) => ({ key: String(r.id), ids: [r.id], value: r.rate })),

    // No artist at all. The fix takes artist and title from a file name that has both.
    untagged: () =>
      all<{ id: number; rel: string }>(`SELECT t.id, t.rel_path AS rel FROM tracks t
        WHERE ${PRESENT} AND NOT EXISTS (SELECT 1 FROM track_artists WHERE track_id = t.id)
        ORDER BY t.rel_path, t.id`).map((r) => {
        const named = taggable(r.rel) === null ? null : fromFileName(r.rel);
        const edits: TagEdit[] = named
          ? [{ trackId: r.id, set: { title: named.title, artists: [named.artist] }, rename: null }]
          : [];
        return { key: String(r.id), ids: [r.id], value: null, edits };
      }),

    seekHeader: () =>
      all<{ id: number }>(`SELECT t.id FROM tracks t WHERE ${PRESENT}
        AND t.mp3_header = 'none' AND t.probed_mtime = t.mtime_ms ORDER BY t.rel_path, t.id`).map(
        (r) => ({ key: String(r.id), ids: [r.id], value: null }),
      ),
  };

  const ignored = (check: CheckId): Set<string> =>
    new Set(
      db.prepare('SELECT key FROM doctor_ignored WHERE "check" = ?').pluck().all(check) as string[],
    );
  const raw = (check: CheckId): Raw[] => {
    const skip = ignored(check);
    return finders[check]().filter((f) => !skip.has(f.key));
  };

  const songStmt = db.prepare(`SELECT t.id, t.title, t.duration_ms AS durationMs, t.size,
      t.codec, t.bitrate, t.play_count AS plays, t.rel_path AS rel, r.path AS root,
      coalesce((SELECT group_concat(a.name, ', ' ORDER BY ta.position) FROM track_artists ta
        JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id
        AND ta.role = 'primary'), '') AS artist,
      al.title AS album, aa.name AS albumArtist
    FROM tracks t JOIN library_roots r ON r.id = t.root_id
      LEFT JOIN albums al ON al.id = t.album_id LEFT JOIN artists aa ON aa.id = al.album_artist_id
    WHERE t.id IN (SELECT value FROM json_each(?))`);
  type SongRow = Omit<DoctorSong, 'where' | 'taggable'> & { rel: string; root: string };
  const one = (sql: string): number => db.prepare(sql).pluck().get() as number;
  const folderName = (p: string): string => p.split(/[\\/]/).filter(Boolean).at(-1) ?? p;

  return {
    /** How many findings each check has now, and what the analyzer has yet to measure. */
    summary(): Omit<DoctorSummary, 'probe'> {
      return {
        counts: DOCTOR_CHECKS.map((id) => ({ id, count: raw(id).length })),
        unmeasured: one(`SELECT count(*) FROM tracks WHERE missing_since IS NULL
          AND analyzed_mtime = mtime_ms AND analysis_error IS NULL AND clip_count IS NULL`),
        analyzing: one(`SELECT count(*) FROM tracks WHERE missing_since IS NULL
          AND analyzed_mtime IS NOT mtime_ms`),
        ignored: one('SELECT count(*) FROM doctor_ignored'),
      };
    },

    /** A check's findings, the first FINDINGS_LISTED of them, with their songs. */
    findings(check: CheckId): { findings: Finding[]; total: number } {
      const list = raw(check);
      const shown = list.slice(0, FINDINGS_LISTED).map((f) => ({
        ...f,
        ids: f.ids.slice(0, FINDING_SONGS),
      }));
      const songs = new Map<number, DoctorSong>();
      const wanted = [...new Set(shown.flatMap((f) => f.ids))];
      for (let i = 0; i < wanted.length; i += 5000) {
        const rows = songStmt.all(JSON.stringify(wanted.slice(i, i + 5000))) as SongRow[];
        for (const { rel, root, ...s } of rows)
          songs.set(s.id, {
            ...s,
            where: `${folderName(root)}/${rel}`,
            taggable: taggable(rel) !== null,
          });
      }
      const findings = shown.flatMap((f): Finding[] => {
        const found = f.ids.flatMap((id) => songs.get(id) ?? []);
        if (found.length === 0) return [];
        const keep = new Set(found.map((s) => s.id));
        return [
          {
            key: f.key,
            songs: found,
            value: f.value,
            choices: f.choices ?? [],
            edits: (f.edits ?? []).filter((e) => keep.has(e.trackId)).slice(0, FINDING_SONGS),
          },
        ];
      });
      return { findings, total: list.length };
    },
  };
}
export type Checks = ReturnType<typeof createChecks>;
