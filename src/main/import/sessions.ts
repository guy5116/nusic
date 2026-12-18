// Import sessions (phase-3 §3.1, §3.2). A playlist file or a pasted list is read by the parser
// utility into a draft, held in memory until the user confirms it. Then each playlist in it
// becomes a session: a local playlist, and items in the file's order. The library check fills
// the playlist in batches, one transaction each: songs the library has become tracks, the rest
// ghost rows. When the user asked for it, the songs the library lacks are then looked for on
// YouTube one at a time (matcher.ts, ADR-160): each is classified auto, review or not found, and
// saved with its candidates in one transaction. So an interrupted import resumes at its first
// pending or unsearched item and the playlist keeps the file's order (ADR-151). No path or URL
// from a file is ever opened or fetched (security.md threat 19): a search sends only an entry's
// title, artists, album or ISRC, through the injected `search`; nothing here can spawn or reach
// the network itself. A matched song's download turns its ghost row into the track.
import { randomBytes } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import type Database from 'better-sqlite3';
import { t } from '../../shared/i18n';
import { tagText } from '../../shared/sanitize';
import { watchUrl } from '../../shared/find';
import type { EventPayload } from '../../shared/ipc/contract';
import { PLAYLIST_NAME_MAX } from '../../shared/library';
import {
  FILE_MAX_BYTES,
  IMPORT_EXTENSIONS,
  ImportItemSchema,
  SAMPLE_ROWS,
  SESSIONS_LISTED,
  type Draft,
  type Format,
  type ImportItem,
  type Parsed,
  type ParsedList,
  type SessionRow,
  type Table,
} from '../../shared/playlist-import';
import { err, ok, type AppError, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import type { Found } from '../downloads/candidates';
import { ulid } from '../downloads/jobs';
import { logger } from '../util/logger';
import { detectMapping, itemsFromTable, type ParseJob } from './formats';
import { artistKeys, loadIndex, localPath, matchLocal, titleKey, type LibraryIndex } from './match';
import {
  distrustOf,
  matchItem,
  sourceOf,
  THRESHOLDS,
  type Outcome,
  type Scored,
  type Thresholds,
} from './matcher';

const log = logger('import');

const extOf = (path: string): string => extname(path).slice(1).toLowerCase();

/** Items matched per transaction. */
const BATCH = 200;
/** After YouTube asked to slow down, the next try at the paused budget (it fails at once). */
const RETRY_MS = 60_000;
/** The site asked to slow down: wait, then go on with the same item. */
const SLOW_DOWN = new Set(['RATE_LIMITED', 'YT_BOT_CHECK']);
/** Nothing can be searched until something changes: stop, say why, wait to be asked again. */
const STOP = new Set([
  'TOOL_MISSING',
  'TOOLS_APART',
  'TOOL_BROKEN',
  'NET_OFFLINE',
  'OFFLINE',
  'CANCELED',
]);
/** Any other failure is tried again after the wait; an item failing this often is not found. */
const ITEM_TRIES = 3;
/** Stored JSON the app wrote itself; unreadable reads as nothing. */
export const json = (s: string): unknown => {
  try {
    return JSON.parse(s);
  } catch {
    return null;
  }
};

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
  /**
   * YouTube's candidates for a query (matching.md §1 step 3): the downloads service's search,
   * with its cache, rate budget and yt-dlp. Without it nothing is searched.
   */
  search?: (query: string, signal: AbortSignal) => Promise<Result<Found[]>>;
  /** Queues these watch URLs, each its own song, in the downloads queue (phase-2 §2.3). */
  queue?: (urls: string[]) => Promise<Result<unknown>>;
  /** The settings' thresholds (matching.md §5). */
  thresholds?: () => Thresholds;
  now?: () => number;
  batch?: number;
  retryMs?: number;
  /** Test hook, inside each batch's transaction: a crash test throws here. */
  inBatch?: () => void;
}

export interface Imports {
  /** A playlist file named outside the open dialog (dropped, `--import`) into a draft. */
  readFile(path: string): Promise<Result<Record<string, never>>>;
  /**
   * Playlists another source read (Spotify's API) into a draft, as a file's would be; each
   * session keeps its list's `ref` as its source (ADR-183).
   */
  fromLists(format: Exclude<Format, 'csv'>, source: string, lists: RefList[]): void;
  list(): SessionRow[];
  /** The draft waiting to be confirmed, for a view that opens after it was read. */
  draft(): Draft | null;
  /** Continues every session that was matching or searching when the app stopped. */
  resume(): Promise<void>;
  /** Searches what is left to search: yt-dlp arrived, or offline mode was turned off. */
  search(): Promise<void>;
  /** A YouTube video was downloaded or found in the library: items matched to it get its track. */
  downloaded: (sourceId: string, trackId: number) => void;
  stop(): void;
}

/** A confirmed-or-not draft: its playlists, or a CSV's table waiting for its columns. */
interface Pending {
  draft: Draft;
  lists: { name: string; items: ImportItem[]; ref?: string | undefined }[];
  table: Table | null;
  /** The file's folder (real path): relative locations in it are resolved against it. */
  folder: string | null;
}

/** A list read elsewhere, with the source its session keeps (a Spotify URI). */
export type RefList = ParsedList & { ref?: string | undefined };

/** SessionRow's name for each item status it counts. */
const COUNTED = {
  owned: 'owned',
  auto: 'auto',
  review: 'review',
  not_found: 'missing',
  done: 'downloaded',
} as const;

/**
 * An item's scored candidates, best first, as `match_candidates` keeps them; their IDs. The explain
 * JSON also carries the channel's ID, for channel trust (ADR-163), and the remote thumbnail, which
 * the review queue shows through the image cache (ADR-172).
 */
export function insertCandidates(
  sqlite: Database.Database,
  itemId: number,
  list: readonly Scored[],
): number[] {
  const add = sqlite.prepare(
    `INSERT INTO match_candidates (import_item_id, url, title, channel, album, duration_ms,
       result_type, score, explain_json) VALUES (?, ?, ?, ?, NULL, ?, ?, ?, ?)`,
  );
  return list.map((c) =>
    Number(
      add.run(
        itemId,
        watchUrl(c.found.id),
        c.found.title,
        c.found.channel,
        c.found.durationS === null ? null : Math.round(c.found.durationS * 1000),
        c.found.artTrack ? 'song' : 'video',
        c.score,
        JSON.stringify({
          ...c.explain,
          channelId: c.found.channelId,
          thumbnail: c.found.thumbnail,
        }),
      ).lastInsertRowid,
    ),
  );
}

/**
 * Adds items to a session at these positions, normalized as matching reads them (ADR-151); their
 * IDs. A linked playlist's re-check adds what upstream added this way (phase-3 §3.6).
 */
export function insertItems(
  sqlite: Database.Database,
  sessionId: string,
  items: readonly { item: ImportItem; position: number }[],
): number[] {
  const add = sqlite.prepare(
    `INSERT INTO import_items (session_id, position, raw_json, norm_title, norm_artists, album,
       duration_ms, isrc) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  return items.map(({ item, position }) => {
    const n = normalized(item);
    return Number(
      add.run(
        sessionId,
        position,
        JSON.stringify(item),
        n.title,
        n.artists,
        item.album,
        item.durationMs,
        item.isrc,
      ).lastInsertRowid,
    );
  });
}

/** An entry's normalized title and artists (a JSON array), as `import_items` keeps them. */
export function normalized(item: ImportItem): { title: string; artists: string } {
  const { key, featured } = titleKey(item.title);
  return {
    title: key,
    artists: JSON.stringify([...new Set([...artistKeys(item.artists), ...featured])]),
  };
}

export function createImports(deps: ImportsDeps): Imports {
  const { sqlite } = deps;
  const now = deps.now ?? Date.now;
  const batch = deps.batch ?? BATCH;
  let pending: Pending | null = null;
  let running: Promise<void> | null = null;
  let searching: Promise<void> | null = null;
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

  function draftOf(
    p: Parsed | { format: Exclude<Format, 'csv'>; lists: RefList[] },
    source: string,
    folder: string | null,
  ): Pending {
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
    const lists = p.lists.map((l: RefList) => ({
      name: short(l.name ?? (l.liked ? t('import.liked') : stem)),
      items: l.items,
      skipped: l.skipped,
      ref: l.ref,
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
    (list: Pending['lists'][number], d: Pending, search: boolean): number => {
      const id = ulid(now());
      const playlistId = deps.createPlaylist(list.name);
      sqlite
        .prepare(
          `INSERT INTO import_sessions (id, source_kind, source_ref, name, status, created_at,
             playlist_id, search) VALUES (?, ?, ?, ?, 'matching', ?, ?, ?)`,
        )
        .run(
          id,
          d.draft.format,
          list.ref ?? d.draft.source,
          list.name,
          now(),
          playlistId,
          search ? 1 : 0,
        );
      insertItems(
        sqlite,
        id,
        list.items.map((raw, i) => ({
          // A relative path is resolved against the file's folder now, as text (ADR-151).
          item: { ...raw, location: localPath(raw.location, d.folder) ?? raw.location },
          position: i + 1,
        })),
      );
      return playlistId;
    },
  );

  const st = {
    session: sqlite.prepare(
      'SELECT status, playlist_id AS playlistId, search FROM import_sessions WHERE id = ?',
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
    unsearched: sqlite
      .prepare(`SELECT 1 FROM import_items WHERE session_id = ? AND status = 'search' LIMIT 1`)
      .pluck(),
    hasTrack: sqlite.prepare('SELECT 1 FROM tracks WHERE id = ?').pluck(),
    addRow: sqlite.prepare(
      `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason, position)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    touch: sqlite.prepare('UPDATE playlists SET updated_at = ? WHERE id = ?'),
  };

  /** Matches the next batch of a session's items; false when the session is finished. */
  const step = sqlite.transaction((id: string, index: LibraryIndex): boolean => {
    const s = st.session.get(id) as
      { status: string; playlistId: number | null; search: number } | undefined;
    if (s?.status !== 'matching') return false;
    if (s.playlistId === null) {
      st.setStatus.run('canceled', id); // the user deleted the playlist
      return false;
    }
    const items = st.items.all(id, batch) as { id: number; position: number; raw: string }[];
    if (items.length === 0) {
      st.setStatus.run(st.unsearched.get(id) === undefined ? 'done' : 'searching', id);
      st.touch.run(now(), s.playlistId);
      return false;
    }
    for (const row of items) {
      const parsed = ImportItemSchema.safeParse(json(row.raw));
      if (!parsed.success) {
        st.setItem.run('skipped', null, row.id);
        continue;
      }
      const item = parsed.data;
      const found = matchLocal(index, item);
      // A track deleted since the index was read is not owned any more.
      const trackId = found !== null && st.hasTrack.get(found) !== undefined ? found : null;
      // A song the library lacks waits for its search, when there is one to make (ADR-160).
      const missing = s.search && sourceOf(item).artists.length > 0 ? 'search' : 'not_found';
      st.setItem.run(trackId === null ? missing : 'owned', trackId, row.id);
      const ghost =
        trackId === null
          ? JSON.stringify({
              title: item.title,
              artists: item.artists,
              album: item.album,
              durationMs: item.durationMs,
              item: row.id, // the row becomes its track once it is downloaded (downloaded())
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
    // The songs the library lacks are searched for after its check, on their own line.
    return running.then(search);
  }

  const sq = {
    session: sqlite.prepare(
      `SELECT id, playlist_id AS playlistId FROM import_sessions WHERE status = 'searching'
       ORDER BY created_at, rowid LIMIT 1`,
    ),
    item: sqlite.prepare(
      `SELECT id, raw_json AS raw FROM import_items WHERE session_id = ? AND status = 'search'
       ORDER BY position LIMIT 1`,
    ),
    status: sqlite.prepare('SELECT status FROM import_items WHERE id = ?').pluck(),
    trust: sqlite.prepare('SELECT channel_id AS id, accepted, rejected FROM channel_trust'),
    dropCandidates: sqlite.prepare('DELETE FROM match_candidates WHERE import_item_id = ?'),
    verdict: sqlite.prepare(
      'UPDATE import_items SET status = ?, chosen_candidate_id = ?, track_id = ? WHERE id = ?',
    ),
    known: sqlite
      .prepare(`SELECT track_id FROM track_sources WHERE kind = 'youtube' AND source_id = ?`)
      .pluck(),
    playlist: sqlite
      .prepare(
        `SELECT s.playlist_id FROM import_items i JOIN import_sessions s ON s.id = i.session_id
         WHERE i.id = ?`,
      )
      .pluck(),
    fill: sqlite.prepare(
      `UPDATE playlist_items SET track_id = ?, ghost_json = NULL, ghost_reason = NULL
       WHERE playlist_id = ? AND track_id IS NULL AND ghost_reason = 'unmatched'
         AND json_extract(ghost_json, '$.item') = ?`,
    ),
    matched: sqlite.prepare(
      `SELECT i.id, c.score FROM match_candidates c
       JOIN import_items i ON i.id = c.import_item_id AND i.chosen_candidate_id = c.id
       WHERE c.url = ? AND i.status = 'auto'`,
    ),
    provenance: sqlite.prepare(
      `UPDATE track_sources SET import_item_id = ?, match_score = ?
       WHERE kind = 'youtube' AND source_id = ? AND import_item_id IS NULL`,
    ),
  };

  /** An item's ghost row becomes its track: owned, or downloaded. */
  function fill(itemId: number, trackId: number): void {
    const playlistId = sq.playlist.get(itemId) as number | null | undefined;
    if (playlistId != null) sq.fill.run(trackId, playlistId, itemId);
  }

  /**
   * The next item to search, in the oldest searching session; a session with nothing left is
   * done, one whose playlist was deleted is canceled.
   */
  const nextToSearch = sqlite.transaction((): { id: number; item: ImportItem } | null => {
    for (;;) {
      const s = sq.session.get() as { id: string; playlistId: number | null } | undefined;
      if (!s) return null;
      const row = sq.item.get(s.id) as { id: number; raw: string } | undefined;
      if (s.playlistId === null || !row) {
        st.setStatus.run(s.playlistId === null ? 'canceled' : 'done', s.id);
        if (s.playlistId !== null) st.touch.run(now(), s.playlistId);
        continue;
      }
      const parsed = ImportItemSchema.safeParse(json(row.raw));
      if (parsed.success) return { id: row.id, item: parsed.data };
      st.setItem.run('skipped', null, row.id);
    }
  });

  /** An item's verdict and its best candidates, in one transaction (matching.md §1 step 4). */
  const save = sqlite.transaction((itemId: number, o: Outcome): void => {
    if (sq.status.get(itemId) !== 'search') return; // its session was deleted meanwhile
    sq.dropCandidates.run(itemId);
    const ids = insertCandidates(sqlite, itemId, o.candidates);
    const auto = o.verdict === 'auto' ? o.candidates[0] : undefined;
    // Its source is in the library already: owned, with nothing to download (§1 step 1).
    const own = auto ? (sq.known.get(auto.found.id) as number | undefined) : undefined;
    sq.verdict.run(own ? 'owned' : o.verdict, auto ? (ids[0] ?? null) : null, own ?? null, itemId);
    if (own) fill(itemId, own);
  });

  /** Why the search stopped, told once until it starts again. */
  let told: string | null = null;
  function stopped(e: AppError): void {
    if (told === e.code) return;
    told = e.code;
    deps.notify({
      level: 'info',
      messageKey:
        e.code === 'TOOL_MISSING'
          ? 'notice.import.needsYtdlp'
          : e.code === 'NET_OFFLINE'
            ? 'notice.import.offline'
            : 'notice.import.searchStopped',
    });
    log.warn('import search stopped', e.code);
  }

  /** Read through a call: a quit can land during any await. */
  const quitting = (): boolean => quit.signal.aborted;

  /**
   * Searches the songs the library lacks, one at a time, oldest session first (matching.md §1).
   * A missing tool, offline mode or a failed search stops it until something starts it again;
   * a site asking to slow down only makes it wait.
   */
  async function searchLoop(): Promise<void> {
    const find = deps.search;
    if (!find) return;
    let trust: Map<string, { accepted: number; rejected: number }> | null = null;
    let failing = -1;
    let tries = 0;
    try {
      while (!quit.signal.aborted) {
        const next = nextToSearch();
        if (!next) break;
        trust ??= new Map(
          (sq.trust.all() as { id: string; accepted: number; rejected: number }[]).map((t) => [
            t.id,
            t,
          ]),
        );
        const known = trust;
        const r = await matchItem(next.item, (q) => find(q, quit.signal), {
          thresholds: deps.thresholds?.() ?? THRESHOLDS,
          distrust: (id) => distrustOf(id === null ? undefined : known.get(id)),
        });
        if (quitting()) break;
        if (!r.ok) {
          if (STOP.has(r.error.code)) {
            stopped(r.error);
            break;
          }
          // One item's search failing again and again doesn't hold up the rest.
          tries = next.id === failing ? tries + 1 : 1;
          failing = next.id;
          if (!SLOW_DOWN.has(r.error.code) && tries >= ITEM_TRIES) {
            log.warn('import search gave up on an item', r.error.code);
            save(next.id, { verdict: 'not_found', candidates: [], searches: 0 });
            publish(false);
            continue;
          }
          await sleep(deps.retryMs ?? RETRY_MS, undefined, { signal: quit.signal }).catch(
            () => undefined,
          );
          continue;
        }
        told = null;
        save(next.id, r.value);
        publish(false);
      }
      // Sessions whose last items were just searched are finished now.
      if (!quitting()) nextToSearch();
    } catch (e) {
      log.error('import search stopped', e);
    }
    publish(true);
  }

  /** One search loop at a time; asked again while it runs, it runs once more when done. */
  let again = false;
  const askedAgain = (): boolean => again; // set during the await
  function search(): Promise<void> {
    if (searching) {
      again = true;
      return searching;
    }
    searching = (async () => {
      do {
        again = false;
        await searchLoop();
      } while (askedAgain() && !quitting());
    })().finally(() => {
      searching = null;
    });
    return searching;
  }

  /** Every item matched to this video gets its track; the first carries the provenance. */
  const downloaded = sqlite.transaction((sourceId: string, trackId: number): number => {
    const rows = sq.matched.all(watchUrl(sourceId)) as { id: number; score: number }[];
    for (const r of rows) {
      st.setItem.run('done', trackId, r.id);
      fill(r.id, trackId);
    }
    const [first] = rows;
    if (first) sq.provenance.run(first.id, first.score, sourceId);
    return rows.length;
  });

  /** A playlist file the user chose, dropped or named on the command line, into a draft. */
  async function readFile(path: string): Promise<Result<Record<string, never>>> {
    // A path from outside the open dialog: only a playlist file, never a FIFO or a device.
    if (!isAbsolute(path) || !(IMPORT_EXTENSIONS as readonly string[]).includes(extOf(path)))
      return fail('IMPORT_FILE_UNREADABLE', 'error.importFile.unreadable');
    const s = await stat(path).catch(() => null);
    // Only a regular file: a FIFO or device would block the reader (security.md threat 17).
    if (!s?.isFile()) return fail('IMPORT_FILE_UNREADABLE', 'error.importFile.unreadable');
    if (s.size > FILE_MAX_BYTES) return fail('IMPORT_FILE_TOO_LARGE', 'error.importFile.tooLarge');
    const folder = await realpath(dirname(path)).catch(() => dirname(path));
    // A file name may hold control characters; it names the playlist and the session.
    return read({ path }, tagText(basename(path), 255), folder);
  }

  onMainCommand('import.chooseFile', async ({ path }, origin) => {
    // Only `nusic --import <file>` names a file; the UI always asks with the dialog (ADR-333).
    if (path !== undefined)
      return origin === 'cli' ? readFile(path) : err('CMD_FORBIDDEN', 'error.cmd.forbidden');
    const chosen = await deps.pickFile();
    return chosen === null ? ok({}) : readFile(chosen);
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
    (chosen: Pending['lists'], d: Pending, search: boolean): number[] =>
      chosen.map((list) => create(list, d, search)),
  );

  onMainCommand('import.start', ({ token, lists, mapping: chosenMapping, name, search }) => {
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
      [first] = createAll(chosen, d, search === true && deps.search !== undefined);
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

  // A session's matched songs join the downloads queue in its order, each its own song; what is
  // queued already is left as it is (phase-2 §2.3). The ghosts fill in as they finish.
  onMainCommand('import.download', async ({ id }) => {
    const urls = sqlite
      .prepare(
        `SELECT c.url FROM import_items i JOIN match_candidates c ON c.id = i.chosen_candidate_id
         WHERE i.session_id = ? AND i.status = 'auto' ORDER BY i.position`,
      )
      .pluck()
      .all(id) as string[];
    if (urls.length === 0 || !deps.queue)
      return fail('IMPORT_NOTHING_MATCHED', 'error.importFile.nothingMatched');
    const r = await deps.queue([...new Set(urls)]);
    return r.ok ? ok({}) : r;
  });

  return {
    readFile,
    fromLists: (format, source, lists) => {
      pending = draftOf({ format, lists }, tagText(source, 255), null);
      deps.publishDraft(pending.draft);
      deps.open('imports');
    },
    draft: () => pending?.draft ?? null,
    list: () =>
      sqlite
        .prepare(
          `SELECT s.id, s.name, s.source_kind AS format, s.source_ref AS source, s.status,
             s.created_at AS createdAt, s.playlist_id AS playlistId,
             (SELECT count(*) FROM import_items i
              WHERE i.session_id = s.id AND i.status != 'removed') AS total,
             ${(['owned', 'auto', 'review', 'not_found', 'done'] as const)
               .map(
                 (k) =>
                   `(SELECT count(*) FROM import_items i
                     WHERE i.session_id = s.id AND i.status = '${k}') AS ${COUNTED[k]},`,
               )
               .join('\n')}
             (SELECT count(*) FROM import_items i
              WHERE i.session_id = s.id AND i.status IN ('pending', 'search')) AS pending
           FROM import_sessions s ORDER BY s.created_at DESC, s.rowid DESC LIMIT ${String(SESSIONS_LISTED)}`,
        )
        .all() as SessionRow[],
    resume: run,
    search,
    downloaded: (sourceId, trackId) => {
      if (downloaded(sourceId, trackId) > 0) publish(true);
    },
    stop: () => {
      quit.abort();
    },
  };
}
