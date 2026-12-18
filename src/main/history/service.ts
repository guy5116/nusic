// Listening-history import (phase-3 §3.7, ADR-450 to ADR-457). Spotify's streaming histories and
// ListenBrainz's export are files the user picks (or the folder holding them), each read by the
// parser utility; Last.fm's scrobbles are read through 4.9's client, paced with 3.5's sources.
// Plays are matched to library songs with 3.1's library check (MusicBrainz ID and ISRC first,
// then the normalized title and an artist), saved as `import:<service>` plays of one
// `history_imports` row, and never scrobbled: nothing here goes through the listening recorder.
// A play already in the history (a local listen Nusic scrobbled, an earlier import) is left out.
// An import is undone, or removed later, as a whole. Plays that matched no song keep their
// snapshot and find their song when it is added later. No file is ever written or moved.
import { lstat, readdir, stat } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  HISTORY_FILES_MAX,
  HISTORY_LISTED,
  HISTORY_MAX,
  type HistoryFile,
  type HistoryImport,
  type HistoryPlay,
  type HistorySource,
  type HistoryState,
} from '../../shared/history';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { ISRC, MBID, type ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import { onMainCommand } from '../commands/dispatcher';
import { loadIndex, matchLocal } from '../import/match';
import type { UndoLog } from '../library/undo';
import type { NetClient } from '../net/client';
import { recentTracks, type LastfmKey } from '../scrobble/lastfm';
import { logger } from '../util/logger';

const log = logger('history');

/** Plays saved or removed per transaction, so main answers between them. */
const CHUNK = 5_000;
/**
 * A play of the same title starting this close to one already in the history is that play: the
 * basic Spotify history gives starts to the minute, and a scrobble of a local listen its second.
 */
export const SAME_PLAY_MS = 60_000;
/** The library stays quiet this long before unmatched plays look for new songs. */
const ATTACH_DELAY_MS = 2_000;
/** Folders are searched this deep below the one chosen. */
const DEPTH = 4;
const EXTENSIONS = new Set(['.json', '.jsonl']);
/** Spotify's extended history first: its basic one repeats part of it, to the minute. */
const ORDER = ['spotify', 'spotify-basic', 'listenbrainz'] as const;
/** Parse errors that mean "not a history", not "couldn't read it". */
const NOT_HISTORY = new Set(['IMPORT_FILE_UNSUPPORTED', 'IMPORT_FILE_EMPTY']);

/** What an imported play's snapshot keeps: enough to show it and to find its song later. */
const SnapSchema = z.object({
  title: z.string(),
  artists: z.string().optional(),
  album: z.string().nullable().optional(),
  mbid: z.string().regex(MBID).optional(),
  isrc: z.string().regex(ISRC).optional(),
});

export interface HistoryDeps {
  sqlite: Database.Database;
  /** Runs the parser utility on one history file. */
  parse: (path: string) => Promise<Result<HistoryFile>>;
  /** The native picker: the files or folders chosen, or null. */
  pick: () => Promise<string[] | null>;
  /** Asks natively; Cancel is the default. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  /** The Scrobbling page's Last.fm connection (4.9), or null. */
  lastfm: () => (LastfmKey & { session: string; user: string }) | null;
  /** 3.5's sources: one read at a time, every request a second apart (ADR-194). */
  paced: <T>(read: (pace: () => Promise<void>) => Promise<Result<T>>) => Promise<Result<T>>;
  http: Pick<NetClient, 'request'>;
  undoLog: UndoLog;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** The imports or the work under way changed. */
  changed: (s: HistoryState) => void;
  now?: () => number;
  pause?: () => Promise<void>;
  attachDelayMs?: number;
}

export interface History {
  state(): HistoryState;
  /** Finishes saves and removals a quit cut short, then looks for songs added since. */
  start(): Promise<void>;
  /** Songs were added: unmatched imported plays look for theirs once the library settles. */
  kick(): void;
  /** Undoes an import (`edit.undo`): its plays leave the history. */
  undo(id: number): Promise<void>;
  /** Resolves once the writes asked for so far are done (tests). */
  idle(): Promise<void>;
  stop(): void;
}

const snapshot = (p: HistoryPlay): string =>
  JSON.stringify({
    title: p.title,
    artists: p.artists.join(', '),
    album: p.album,
    ...(p.mbid === null ? {} : { mbid: p.mbid }),
    ...(p.isrc === null ? {} : { isrc: p.isrc }),
  });

const itemOf = (
  p: Pick<HistoryPlay, 'title' | 'artists' | 'album' | 'isrc' | 'mbid'>,
): ImportItem => ({
  title: p.title,
  artists: p.artists,
  album: p.album,
  durationMs: null,
  isrc: p.isrc,
  mbid: p.mbid,
  location: null,
});

/** The history files among the chosen paths: folders searched, links inside them not followed. */
export async function historyFiles(
  paths: readonly string[],
  signal?: AbortSignal,
): Promise<string[]> {
  const out: string[] = [];
  const walk = async (p: string, depth: number): Promise<void> => {
    if (out.length >= HISTORY_FILES_MAX || signal?.aborted) return;
    // What the user chose may be a link; what a folder holds is looked at, not followed.
    const s = await (depth === 0 ? stat(p) : lstat(p)).catch(() => null);
    if (s?.isFile()) {
      if (EXTENSIONS.has(extname(p).toLowerCase())) out.push(p);
    } else if (s?.isDirectory() && depth < DEPTH) {
      const names = await readdir(p).catch(() => []);
      for (const n of names.sort()) await walk(join(p, n), depth + 1);
    }
  };
  for (const p of paths) await walk(p, 0);
  return out;
}

export function createHistory(deps: HistoryDeps): History {
  const db = deps.sqlite;
  const now = deps.now ?? Date.now;
  const pause = deps.pause ?? (() => new Promise<void>((r) => setImmediate(r)));
  const st = {
    begin: db.prepare('INSERT INTO history_imports (source, name, created_at) VALUES (?, ?, ?)'),
    finish: db.prepare(`UPDATE history_imports SET finished_at = @at, skipped = @skipped,
      plays = @plays, matched = @matched, first_at = @first, last_at = @last WHERE id = @id`),
    unfinish: db.prepare('UPDATE history_imports SET finished_at = NULL WHERE id = ?'),
    unfinished: db.prepare('SELECT id FROM history_imports WHERE finished_at IS NULL').pluck(),
    exists: db.prepare('SELECT 1 FROM history_imports WHERE id = ?').pluck(),
    dropPlays: db.prepare(`DELETE FROM plays WHERE id IN
      (SELECT id FROM plays WHERE history_id = ? LIMIT ${String(CHUNK)})`),
    dropImport: db.prepare('DELETE FROM history_imports WHERE id = ?'),
    // Left out when a play of the same title or song, not from this import, started within
    // SAME_PLAY_MS (a scrobble Last.fm corrected keeps its song).
    insert: db.prepare(`INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened,
        completed, skipped, source, history_id)
      SELECT @trackId, @snap, @at, @ms, @completed, @skipped, @source, @id
      WHERE NOT EXISTS (SELECT 1 FROM plays p
        WHERE p.started_at BETWEEN @at - ${String(SAME_PLAY_MS)} AND @at + ${String(SAME_PLAY_MS)}
          AND p.history_id IS NOT @id
          AND (p.track_snapshot_json ->> '$.title' = @title COLLATE NOCASE
            OR p.track_id = @trackId))`),
    newest: db
      .prepare(
        `SELECT max(last_at) FROM history_imports
      WHERE source = 'lastfm' AND name = ? AND finished_at IS NOT NULL`,
      )
      .pluck(),
    duration: db.prepare('SELECT duration_ms FROM tracks WHERE id = ?').pluck(),
    topTrack: db.prepare('SELECT coalesce(max(id), 0) FROM tracks').pluck(),
    // A page at a time, through the track index: unmatched plays may be most of 500,000.
    unmatched: db.prepare(`SELECT id, history_id AS h, track_snapshot_json AS snap
      FROM plays INDEXED BY plays_track_idx
      WHERE track_id IS NULL AND history_id IS NOT NULL AND id > ? ORDER BY id
      LIMIT ${String(CHUNK)}`),
    // A scrobble's length is the song's (ADR-453).
    attach: db.prepare(`UPDATE plays SET track_id = @trackId,
        ms_listened = CASE WHEN ms_listened = 0
          THEN coalesce((SELECT duration_ms FROM tracks WHERE id = @trackId), 0)
          ELSE ms_listened END
      WHERE id = @id AND track_id IS NULL`),
    allMatched: db.prepare('UPDATE history_imports SET matched = plays'),
    unmatchedIn: db.prepare('UPDATE history_imports SET matched = max(0, plays - ?) WHERE id = ?'),
    list: db.prepare(`SELECT id, source, name, created_at AS createdAt, skipped, plays, matched,
        first_at AS "from", last_at AS "to"
      FROM history_imports WHERE finished_at IS NOT NULL
      ORDER BY created_at DESC, id DESC LIMIT ${String(HISTORY_LISTED)}`),
  };

  let imports = st.list.all() as HistoryImport[];
  let busy: HistoryState['busy'] = null;
  let reading: AbortController | null = null;
  let stopped = false;
  const state = (): HistoryState => ({ imports, busy });
  const emit = (): void => {
    deps.changed(state());
  };
  const refresh = (): void => {
    imports = st.list.all() as HistoryImport[];
    emit();
  };
  const progress = (b: HistoryState['busy']): void => {
    busy = b;
    emit();
  };

  /** Writes run one at a time: a save, a removal, an attach pass. A failure is told with `failKey`. */
  let queue = Promise.resolve();
  function serial(fn: () => Promise<void>, failKey?: string): Promise<void> {
    const p = queue.then(fn);
    queue = p.catch((e: unknown) => {
      log.error('history write failed', e);
      if (failKey) deps.notify({ level: 'error', messageKey: failKey });
    });
    return queue;
  }

  /** An import's plays, a chunk at a time; unfinished first, so a quit part-way is finished later. */
  async function drop(id: number): Promise<void> {
    st.unfinish.run(id);
    while (st.dropPlays.run(id).changes > 0) await pause();
    st.dropImport.run(id);
    refresh();
  }

  /** Removes an import still there; false when it was gone already (undone, say). */
  async function remove(id: number): Promise<boolean> {
    let removed = false;
    await serial(async () => {
      if (st.exists.get(id) === undefined) return;
      await drop(id);
      removed = true;
    }, 'error.history.removeFailed');
    return removed;
  }

  /** Matches, saves and announces one import. Returns once it is saved or found to add nothing. */
  async function save(
    source: HistorySource,
    name: string,
    plays: HistoryPlay[],
    leftOut: number,
  ): Promise<void> {
    const kept = plays.sort((a, b) => b.at - a.at).slice(0, HISTORY_MAX);
    let skipped = leftOut + plays.length - kept.length;
    progress({ step: 'saving', done: 0, total: kept.length });
    const index = await loadIndex(db, pause);
    // One library check per song, not per play.
    const songs = new Map<string, { trackId: number | null; ms: number }>();
    const seen = new Set<string>();
    const rows: {
      trackId: number | null;
      snap: string;
      at: number;
      ms: number;
      completed: number;
      skipped: number;
      source: string;
      title: string;
    }[] = [];
    for (const p of kept) {
      const twice = `${String(p.at)}\u001f${p.title.toLowerCase()}`;
      if (seen.has(twice)) continue; // the same file chosen twice
      seen.add(twice);
      const key = [p.title, p.mbid, p.isrc, ...p.artists].join('\u001f');
      let song = songs.get(key);
      if (!song) {
        const trackId = matchLocal(index, itemOf(p));
        const ms = trackId === null ? null : (st.duration.get(trackId) as number | null);
        song = { trackId, ms: ms ?? 0 };
        songs.set(key, song);
        if (songs.size % 500 === 0) await pause();
      }
      rows.push({
        trackId: song.trackId,
        snap: snapshot(p),
        at: p.at,
        ms: p.ms || song.ms,
        completed: p.completed ? 1 : 0,
        skipped: p.skipped ? 1 : 0,
        source: `import:${source}`,
        title: p.title,
      });
    }
    skipped += kept.length - rows.length;
    const id = Number(st.begin.run(source, tagText(name, 300), now()).lastInsertRowid);
    let saved = 0;
    let matched = 0;
    let first = Infinity;
    let last = -Infinity;
    const write = db.transaction((chunk: typeof rows) => {
      for (const r of chunk) {
        if (st.insert.run({ ...r, id }).changes === 0) continue;
        saved++;
        if (r.trackId !== null) matched++;
        first = Math.min(first, r.at);
        last = Math.max(last, r.at);
      }
    });
    try {
      for (let i = 0; i < rows.length; i += CHUNK) {
        if (stopped) return; // quitting: the next launch removes the unfinished import
        write(rows.slice(i, i + CHUNK));
        progress({ step: 'saving', done: Math.min(rows.length, i + CHUNK), total: rows.length });
        await pause();
      }
    } catch (e) {
      // What was written leaves now; if this fails too, the next launch removes it.
      await drop(id).catch(() => undefined);
      throw e;
    }
    const already = rows.length - saved;
    if (saved === 0) {
      st.dropImport.run(id);
      deps.notify({ level: 'info', messageKey: 'notice.history.nothingNew' });
      return;
    }
    db.transaction(() => {
      st.finish.run({
        at: now(),
        skipped: skipped + already,
        plays: saved,
        matched,
        first,
        last,
        id,
      });
      deps.undoLog.push({ kind: 'history_import', payload: { id } });
    })();
    refresh();
    const undo = deps.undoLog.newest();
    deps.notify({
      level: 'info',
      messageKey: 'notice.history.imported',
      params: { count: saved, source: t(`history.source.${source}`), matched, already },
      ...(undo === null ? {} : { undo }),
    });
  }

  function busyNow(): Result<never> {
    deps.notify({ level: 'info', messageKey: 'notice.history.busy' });
    return err('HISTORY_BUSY', 'notice.history.busy');
  }

  /** One import at a time, cancelable; nothing is saved unless everything was read. */
  async function run(
    read: (signal: AbortSignal) => Promise<Result<object>>,
  ): Promise<Result<object>> {
    if (reading) return busyNow();
    reading = new AbortController();
    try {
      return await read(reading.signal);
    } finally {
      reading = null;
      progress(null);
    }
  }

  function canceled(): Result<never> {
    deps.notify({ level: 'info', messageKey: 'notice.history.canceled' });
    return err('HISTORY_CANCELED', 'notice.history.canceled');
  }

  async function files(chosen: string[], signal: AbortSignal): Promise<Result<object>> {
    progress({ step: 'files', done: 0, total: null });
    const paths = await historyFiles(chosen, signal);
    const found = new Map<HistoryFile['format'], { plays: HistoryPlay[]; skipped: number }>();
    let unread = 0;
    let tooLarge = 0;
    for (const [i, path] of paths.entries()) {
      if (signal.aborted) return canceled();
      progress({ step: 'files', done: i, total: paths.length });
      const r = await deps.parse(path);
      if (!r.ok) {
        if (r.error.code === 'IMPORT_FILE_TOO_LARGE') tooLarge++;
        else if (!NOT_HISTORY.has(r.error.code)) unread++;
        continue;
      }
      const g = found.get(r.value.format) ?? { plays: [], skipped: 0 };
      g.plays = g.plays.concat(r.value.plays);
      g.skipped += r.value.skipped;
      // Only the newest are kept: hold no more than that while reading.
      if (g.plays.length > HISTORY_MAX) {
        g.skipped += g.plays.length - HISTORY_MAX;
        g.plays = g.plays.sort((a, b) => b.at - a.at).slice(0, HISTORY_MAX);
      }
      found.set(r.value.format, g);
    }
    if (signal.aborted) return canceled();
    if (tooLarge > 0)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.history.tooLarge',
        params: { count: tooLarge },
      });
    if (unread > 0)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.history.unread',
        params: { count: unread },
      });
    if (found.size === 0) {
      deps.notify({ level: 'warning', messageKey: 'notice.history.noHistory' });
      return err('HISTORY_NONE', 'notice.history.noHistory');
    }
    const name = chosen.map((p) => basename(p)).join(', ');
    for (const format of ORDER) {
      const g = found.get(format);
      if (!g) continue;
      const source = format === 'listenbrainz' ? 'listenbrainz' : 'spotify';
      await serial(() => save(source, name, g.plays, g.skipped), 'error.history.failed');
    }
    return ok({});
  }

  async function lastfm(signal: AbortSignal): Promise<Result<object>> {
    const c = deps.lastfm();
    if (!c) {
      deps.notify({ level: 'error', messageKey: 'error.sources.lastfmNotConnected' });
      return err('SOURCE_NOT_CONNECTED', 'error.sources.lastfmNotConnected');
    }
    progress({ step: 'lastfm', done: 0, total: null });
    // Only scrobbles newer than this account's last import: an import is saved whole or not at all.
    const newest = st.newest.get(tagText(c.user, 300)) as number | null;
    const range = {
      from: newest === null ? 0 : Math.floor(newest / 1000),
      to: Math.floor(now() / 1000),
    };
    const r = await deps.paced((pace) =>
      recentTracks(
        deps.http,
        c,
        c.session,
        c.user,
        range,
        pace,
        (done, total) => {
          progress({ step: 'lastfm', done, total });
        },
        signal,
      ),
    );
    if (!r.ok) {
      // Busy was told by the sources; a cancel is told here.
      if (r.error.code === 'HISTORY_CANCELED') return canceled();
      if (r.error.code !== 'SOURCE_BUSY')
        deps.notify({ level: 'error', messageKey: r.error.messageKey });
      return r;
    }
    if (r.value.plays.length === 0) {
      deps.notify({ level: 'info', messageKey: 'notice.history.nothingNew' });
      return ok({});
    }
    await serial(
      () => save('lastfm', c.user, r.value.plays, r.value.skipped),
      'error.history.failed',
    );
    return ok({});
  }

  // ponytail: tracks are looked at once, by ID; a song that was missing and comes back keeps its
  // old ID and isn't looked at again (a full pass at the next launch finds it).
  let looked = 0;
  /** Unmatched imported plays look for songs added since the last pass; each import's count follows. */
  async function attach(): Promise<void> {
    const top = st.topTrack.get() as number;
    if (top <= looked) return;
    if (st.unmatched.get(0) === undefined) {
      looked = top;
      if (imports.some((i) => i.matched < i.plays)) {
        st.allMatched.run();
        refresh();
      }
      return;
    }
    const index = await loadIndex(db, pause, looked);
    looked = top;
    const songs = new Map<string, { item: ImportItem; ids: number[] }>();
    const unmatched = new Map<number, number>();
    const ofPlay = new Map<number, number>();
    for (let after = 0; ;) {
      const page = st.unmatched.all(after) as { id: number; h: number; snap: string }[];
      const end = page.at(-1);
      if (!end) break;
      after = end.id;
      for (const r of page) {
        unmatched.set(r.h, (unmatched.get(r.h) ?? 0) + 1);
        ofPlay.set(r.id, r.h);
        let raw: unknown = null;
        try {
          raw = JSON.parse(r.snap);
        } catch {
          // an unreadable snapshot stays unmatched
        }
        const s = SnapSchema.safeParse(raw);
        if (!s.success) continue;
        const key = [s.data.title, s.data.artists, s.data.mbid, s.data.isrc].join('\u001f');
        const song = songs.get(key) ?? {
          item: itemOf({
            title: s.data.title,
            artists: s.data.artists ? [s.data.artists] : [],
            album: s.data.album ?? null,
            isrc: s.data.isrc ?? null,
            mbid: s.data.mbid ?? null,
          }),
          ids: [],
        };
        song.ids.push(r.id);
        songs.set(key, song);
      }
      await pause();
    }
    const found: { id: number; trackId: number }[] = [];
    let n = 0;
    for (const { item, ids } of songs.values()) {
      const trackId = matchLocal(index, item);
      if (trackId !== null) for (const id of ids) found.push({ id, trackId });
      if (++n % 500 === 0) await pause();
    }
    const write = db.transaction((chunk: typeof found) => {
      for (const f of chunk) {
        if (st.attach.run(f).changes === 0) continue;
        const h = ofPlay.get(f.id);
        if (h !== undefined) unmatched.set(h, (unmatched.get(h) ?? 1) - 1);
      }
    });
    for (let i = 0; i < found.length; i += CHUNK) {
      write(found.slice(i, i + CHUNK));
      await pause();
    }
    // Recounted whole: a song removed since leaves its plays unmatched again.
    db.transaction(() => {
      st.allMatched.run();
      for (const [h, count] of unmatched) st.unmatchedIn.run(count, h);
    })();
    refresh();
  }

  let timer: NodeJS.Timeout | undefined;
  const kick = (): void => {
    clearTimeout(timer);
    timer = setTimeout(() => void serial(attach), deps.attachDelayMs ?? ATTACH_DELAY_MS);
  };

  onMainCommand('history.chooseFiles', async () => {
    if (reading) return busyNow();
    const chosen = await deps.pick();
    if (!chosen || chosen.length === 0) return ok({});
    return run((signal) => files(chosen, signal));
  });
  onMainCommand('history.lastfm', () => run(lastfm));
  onMainCommand('history.cancel', () => {
    reading?.abort();
  });
  onMainCommand('history.remove', async ({ id }) => {
    const h = imports.find((x) => x.id === id);
    if (!h) return ok({});
    const yes = await deps.confirm({
      message: t('history.remove.message', { name: h.name }),
      detail: t('history.remove.detail', { count: h.plays }),
      yes: t('history.remove.yes'),
    });
    if (yes && (await remove(id)))
      deps.notify({
        level: 'info',
        messageKey: 'notice.history.removed',
        params: { count: h.plays },
      });
    return ok({});
  });

  return {
    state,
    async start() {
      for (const id of st.unfinished.all() as number[]) await serial(() => drop(id));
      await serial(attach);
    },
    kick,
    async undo(id) {
      const removed = await remove(id);
      deps.notify({
        level: 'info',
        messageKey: removed ? 'notice.history.undone' : 'notice.undo.nothing',
      });
    },
    idle: () => queue,
    stop() {
      stopped = true;
      clearTimeout(timer);
      reading?.abort();
    },
  };
}
