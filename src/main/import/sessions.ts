// Import sessions (phase-3 §3.1). A playlist file or a pasted list is read by the parser utility
// into a draft, held in memory until the user confirms it. Then each playlist in it becomes a
// session: a local playlist, and items in the file's order. Matching fills the playlist in
// batches, one transaction each: songs the library has become tracks, the rest ghost rows. So an
// interrupted import resumes at its first pending item and the playlist keeps the file's order
// (ADR-151). Matching is against the library only (ADR-152); no path or URL from a file is ever
// opened or fetched (security.md threat 19), and nothing here can spawn or reach the network.
import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname } from 'node:path';
import type Database from 'better-sqlite3';
import { t } from '../../shared/i18n';
import { tagText } from '../../shared/sanitize';
import type { EventPayload } from '../../shared/ipc/contract';
import { PLAYLIST_NAME_MAX } from '../../shared/library';
import {
  FILE_MAX_BYTES,
  ImportItemSchema,
  SAMPLE_ROWS,
  SESSIONS_LISTED,
  type Draft,
  type ImportItem,
  type Parsed,
  type SessionRow,
  type Table,
} from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import { ulid } from '../downloads/jobs';
import { logger } from '../util/logger';
import { detectMapping, itemsFromTable, type ParseJob } from './formats';
import { artistKeys, loadIndex, localPath, matchLocal, titleKey, type LibraryIndex } from './match';

const log = logger('import');

/** Items matched per transaction. */
const BATCH = 200;

export interface ImportsDeps {
  sqlite: Database.Database;
  /** Runs the parser utility on a file or a pasted list. */
  parse: (job: ParseJob) => Promise<Result<Parsed>>;
  /** A native open dialog; the file the user chose, or null. */
  pickFile: () => Promise<string | null>;
  /** A new empty playlist named `name` (or "name 2"…); its ID. */
  createPlaylist: (name: string) => number;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** The draft the import view shows; null once it is imported or discarded. */
  publishDraft: (d: Draft | null) => void;
  /** Sessions or their counts changed. */
  changed: () => void;
  /** Imported playlists gained items. */
  playlistsChanged: () => void;
  /** Shows a view in the UI (`nav.go`). */
  open: (view: string) => void;
  now?: () => number;
  batch?: number;
  /** Test hook, inside each batch's transaction: a crash test throws here. */
  inBatch?: () => void;
}

export interface Imports {
  list(): SessionRow[];
  /** The draft waiting to be confirmed, for a view that opens after it was read. */
  draft(): Draft | null;
  /** Continues every session that was matching when the app stopped. */
  resume(): Promise<void>;
  stop(): void;
}

/** A confirmed-or-not draft: its playlists, or a CSV's table waiting for its columns. */
interface Pending {
  draft: Draft;
  lists: { name: string; items: ImportItem[] }[];
  table: Table | null;
  /** The file's folder (real path): relative locations in it are resolved against it. */
  folder: string | null;
}

export function createImports(deps: ImportsDeps): Imports {
  const { sqlite } = deps;
  const now = deps.now ?? Date.now;
  const batch = deps.batch ?? BATCH;
  let pending: Pending | null = null;
  let running: Promise<void> | null = null;
  const quit = new AbortController();
  let published = 0;

  const fail = (code: string, messageKey: string): Result<never> => {
    deps.notify({ level: 'error', messageKey });
    return err(code, messageKey);
  };
  /** Counts and playlists, at most every 250 ms while matching, and once at the end. */
  const publish = (final: boolean): void => {
    if (!final && now() - published < 250) return;
    published = now();
    deps.changed();
    deps.playlistsChanged();
  };

  function draftOf(p: Parsed, source: string, folder: string | null): Pending {
    const token = randomBytes(16).toString('hex');
    const stem = tagText(source.replace(/\.[^.]*$/u, '')) || t('import.pasted');
    const short = (s: string): string => s.slice(0, PLAYLIST_NAME_MAX - 12); // room for " 2"…
    if (p.format === 'csv') {
      const { header, rows, skipped } = p.table;
      return {
        draft: {
          token,
          source,
          format: 'csv',
          lists: [{ name: short(stem), count: rows.length, skipped }],
          csv: { header, sample: rows.slice(0, SAMPLE_ROWS), mapping: detectMapping(header) },
        },
        lists: [],
        table: p.table,
        folder,
      };
    }
    const lists = p.lists.map((l) => ({
      name: short(l.name ?? (l.liked ? t('import.liked') : stem)),
      items: l.items,
      skipped: l.skipped,
    }));
    return {
      draft: {
        token,
        source,
        format: p.format,
        lists: lists.map((l) => ({ name: l.name, count: l.items.length, skipped: l.skipped })),
        csv: null,
      },
      lists,
      table: null,
      folder,
    };
  }

  async function read(
    job: ParseJob,
    source: string,
    folder: string | null,
  ): Promise<Result<Record<string, never>>> {
    const r = await deps.parse(job);
    if (!r.ok) return fail(r.error.code, r.error.messageKey);
    pending = draftOf(r.value, source, folder);
    deps.publishDraft(pending.draft);
    deps.open('imports');
    return ok({});
  }

  /** A session, its playlist and its items, in one transaction; the playlist's ID. */
  const create = sqlite.transaction(
    (list: { name: string; items: ImportItem[] }, d: Pending): number => {
      const id = ulid(now());
      const playlistId = deps.createPlaylist(list.name);
      sqlite
        .prepare(
          `INSERT INTO import_sessions (id, source_kind, source_ref, name, status, created_at,
             playlist_id) VALUES (?, ?, ?, ?, 'matching', ?, ?)`,
        )
        .run(id, d.draft.format, d.draft.source, list.name, now(), playlistId);
      const add = sqlite.prepare(
        `INSERT INTO import_items (session_id, position, raw_json, norm_title, norm_artists, album,
           duration_ms, isrc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      list.items.forEach((raw, i) => {
        // A relative path is resolved against the file's folder now, as text (ADR-151).
        const item = { ...raw, location: localPath(raw.location, d.folder) ?? raw.location };
        const { key, featured } = titleKey(item.title);
        const artists = [...new Set([...artistKeys(item.artists), ...featured])];
        add.run(
          id,
          i + 1,
          JSON.stringify(item),
          key,
          JSON.stringify(artists),
          item.album,
          item.durationMs,
          item.isrc,
        );
      });
      return playlistId;
    },
  );

  const st = {
    session: sqlite.prepare(
      'SELECT status, playlist_id AS playlistId FROM import_sessions WHERE id = ?',
    ),
    setStatus: sqlite.prepare('UPDATE import_sessions SET status = ? WHERE id = ?'),
    next: sqlite
      .prepare(
        `SELECT id FROM import_sessions WHERE status = 'matching' ORDER BY created_at, rowid LIMIT 1`,
      )
      .pluck(),
    items: sqlite.prepare(
      `SELECT id, position, raw_json AS raw FROM import_items
       WHERE session_id = ? AND status = 'pending' ORDER BY position LIMIT ?`,
    ),
    setItem: sqlite.prepare('UPDATE import_items SET status = ?, track_id = ? WHERE id = ?'),
    hasTrack: sqlite.prepare('SELECT 1 FROM tracks WHERE id = ?').pluck(),
    addRow: sqlite.prepare(
      `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason, position)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    touch: sqlite.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?'),
  };

  /** Matches the next batch of a session's items; false when the session is finished. */
  const step = sqlite.transaction((id: string, index: LibraryIndex): boolean => {
    const s = st.session.get(id) as { status: string; playlistId: number | null } | undefined;
    if (s?.status !== 'matching') return false;
    if (s.playlistId === null) {
      st.setStatus.run('canceled', id); // the user deleted the playlist
      return false;
    }
    const items = st.items.all(id, batch) as { id: number; position: number; raw: string }[];
    if (items.length === 0) {
      st.setStatus.run('done', id);
      st.touch.run(now(), s.playlistId);
      return false;
    }
    for (const row of items) {
      const parsed = ImportItemSchema.safeParse(JSON.parse(row.raw));
      if (!parsed.success) {
        st.setItem.run('skipped', null, row.id);
        continue;
      }
      const item = parsed.data;
      const found = matchLocal(index, item);
      // A track deleted since the index was read is not owned any more.
      const trackId = found !== null && st.hasTrack.get(found) !== undefined ? found : null;
      st.setItem.run(trackId === null ? 'not_found' : 'owned', trackId, row.id);
      const ghost =
        trackId === null
          ? JSON.stringify({
              title: item.title,
              artists: item.artists,
              album: item.album,
              durationMs: item.durationMs,
              item: row.id, // 3.2 turns this row into its track once it is downloaded
            })
          : null;
      st.addRow.run(s.playlistId, trackId, ghost, ghost && 'unmatched', row.position);
    }
    deps.inBatch?.();
    return true;
  });

  async function loop(): Promise<void> {
    try {
      let index: LibraryIndex | null = null;
      let id = st.next.get() as string | undefined;
      while (id && !quit.signal.aborted) {
        index ??= await loadIndex(sqlite);
        if (step(id, index)) {
          publish(false);
          await new Promise((r) => setImmediate(r));
        } else {
          publish(true);
          id = st.next.get() as string | undefined;
        }
      }
    } catch (e) {
      // The batch in hand was rolled back; the next launch picks it up again.
      log.error('import matching stopped', e);
    }
  }

  /** One loop at a time. `finally` runs after the assignment, even when the loop has no work. */
  function run(): Promise<void> {
    running ??= loop().finally(() => {
      running = null;
    });
    return running;
  }

  onMainCommand('import.chooseFile', async () => {
    const path = await deps.pickFile();
    if (path === null) return ok({});
    const s = await stat(path).catch(() => null);
    // Only a regular file: a FIFO or device would block the reader (security.md threat 17).
    if (!s?.isFile()) return fail('IMPORT_FILE_UNREADABLE', 'error.importFile.unreadable');
    if (s.size > FILE_MAX_BYTES) return fail('IMPORT_FILE_TOO_LARGE', 'error.importFile.tooLarge');
    const folder = await realpath(dirname(path)).catch(() => dirname(path));
    // A file name may hold control characters; it names the playlist and the session.
    return read({ path }, tagText(basename(path), 255), folder);
  });
  onMainCommand('import.pasteList', ({ text }) => read({ text }, '', null));
  onMainCommand('import.discard', () => {
    pending = null;
    deps.publishDraft(null);
  });
  /**
   * Every chosen playlist with its session and items, in one transaction: an import exists whole
   * or not at all, so a crash can't leave some of a file's playlists behind (ADR-151).
   */
  const createAll = sqlite.transaction(
    (chosen: { name: string; items: ImportItem[] }[], d: Pending): number[] =>
      chosen.map((list) => create(list, d)),
  );

  onMainCommand('import.start', ({ token, lists, mapping: chosenMapping, name }) => {
    const d = pending;
    if (d?.draft.token !== token) return fail('IMPORT_DRAFT_GONE', 'error.importFile.draftGone');
    // The columns the user chose, else the ones the header named.
    const mapping = chosenMapping ?? d.draft.csv?.mapping;
    if (d.table && !mapping) return fail('IMPORT_NO_TITLE', 'error.importFile.noTitle');
    const chosen =
      d.table && mapping
        ? [{ name: d.draft.lists[0]?.name ?? '', items: itemsFromTable(d.table, mapping) }]
        : (lists ?? d.lists.map((_, i) => i)).flatMap((i) => d.lists[i] ?? []);
    if (chosen.length === 0) return ok({});
    // The columns chosen hold no titles.
    if (chosen.every((l) => l.items.length === 0))
      return fail('IMPORT_FILE_EMPTY', 'error.importFile.empty');
    const only = chosen.length === 1 ? chosen[0] : undefined;
    if (only && name) only.name = name;
    let first: number | undefined;
    try {
      [first] = createAll(chosen, d);
    } catch (e) {
      log.error('import could not be saved', e); // rolled back; the draft stays for a retry
      return fail('IMPORT_SAVE_FAILED', 'error.importFile.saveFailed');
    }
    pending = null;
    deps.publishDraft(null);
    deps.changed();
    deps.playlistsChanged();
    // One playlist opens, filling in; several stay on the import view with their progress.
    if (only && first !== undefined) deps.open(`playlist/${String(first)}`);
    void run();
    return ok({});
  });

  return {
    draft: () => pending?.draft ?? null,
    list: () =>
      sqlite
        .prepare(
          `SELECT s.id, s.name, s.source_kind AS format, s.source_ref AS source, s.status,
             s.created_at AS createdAt, s.playlist_id AS playlistId,
             (SELECT count(*) FROM import_items i WHERE i.session_id = s.id) AS total,
             (SELECT count(*) FROM import_items i
              WHERE i.session_id = s.id AND i.status = 'owned') AS owned,
             (SELECT count(*) FROM import_items i
              WHERE i.session_id = s.id AND i.status = 'not_found') AS missing,
             (SELECT count(*) FROM import_items i
              WHERE i.session_id = s.id AND i.status = 'pending') AS pending
           FROM import_sessions s ORDER BY s.created_at DESC, s.rowid DESC LIMIT ${String(SESSIONS_LISTED)}`,
        )
        .all() as SessionRow[],
    resume: run,
    stop: () => {
      quit.abort();
    },
  };
}
