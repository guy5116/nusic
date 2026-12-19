// Lyrics for the lyrics panel and the tap-to-sync editor (phase-4 §4.7). Sources in the spec's
// order, the user's own first and synced before unsynced (ADR-280); LRCLIB only when the user
// turned it on and nothing synced is stored (ADR-283). Found and made lyrics are kept in the
// library database; an .lrc beside the song is written only where `lyrics.writeLrc` allows,
// never replacing one unless the editor saves, and then the old one goes to the trash once the new
// one is on disk (ADR-284, ADR-463).
import { randomUUID } from 'node:crypto';
import { open, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { TEMP_FILE_PREFIX } from '../../shared/constants';
import type { EventPayload } from '../../shared/ipc/contract';
import { cleanLyrics, pickLyrics, toLrc, type Lyrics, type LyricsView } from '../../shared/lyrics';
import { err, ok, type Result } from '../../shared/result';
import { extensionOf, lrcSig } from '../../shared/scanner-protocol';
import type { SettingValue } from '../../shared/settings';
import type { Root } from '../library/roots';
import { fsyncFolder } from '../util/atomic';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import { SKIPPED, type Lrclib } from './lrclib';
import type { LyricsStore } from './store';

const log = logger('lyrics');
/** LRCLIB is asked again after this long when it had nothing synced (it fills in over time). */
export const ASK_AGAIN_MS = 30 * 24 * 60 * 60 * 1000;
/** After a lookup that failed, LRCLIB is not asked for that song again for this long. */
export const RETRY_FAILED_MS = 10 * 60 * 1000;

export interface LyricsDeps {
  sqlite: Database.Database;
  store: LyricsStore;
  lrclib: Lrclib;
  root: (id: number) => Root | undefined;
  setting: <Id extends 'lyrics.online' | 'lyrics.writeLrc' | 'network.offline'>(
    id: Id,
  ) => SettingValue<Id>;
  /** Moves a file to the OS trash. */
  trash: (path: string) => Promise<void>;
  changed: (trackId: number) => void;
  notify: (n: EventPayload<'app.notice'>) => void;
  now?: () => number;
}

interface TrackRow {
  id: number;
  title: string;
  rootId: number;
  rel: string;
  durationMs: number | null;
  album: string | null;
  artist: string | null;
}

export function createLyrics(deps: LyricsDeps) {
  const now = deps.now ?? Date.now;
  const trackRow = deps.sqlite.prepare(
    `SELECT t.id, t.title, t.root_id AS rootId, t.rel_path AS rel, t.duration_ms AS durationMs,
       a.title AS album,
       (SELECT r.name FROM track_artists ta JOIN artists r ON r.id = ta.artist_id
        WHERE ta.track_id = t.id AND ta.role = 'primary' ORDER BY ta.position LIMIT 1) AS artist
     FROM tracks t LEFT JOIN albums a ON a.id = t.album_id WHERE t.id = ?`,
  );
  const setSig = deps.sqlite.prepare('UPDATE tracks SET lrc_sig = ? WHERE id = ?');
  const looking = new Set<number>();
  /** Songs whose last lookup failed, and when. */
  const failed = new Map<number, number>();
  /** A Retry-After longer than the client waits: no lookups until then. */
  let pausedUntil = 0;
  /** The song the panel (or editor) last asked about: the only one worth a lookup. */
  let shown = 0;

  const online = (): LyricsView['online'] =>
    !deps.setting('lyrics.online') ? 'off' : deps.setting('network.offline') ? 'offline' : 'on';

  /** Whether an .lrc may be written beside this root's songs. */
  const writable = (root: Root): boolean => {
    const mode = deps.setting('lyrics.writeLrc');
    return mode === 'all' || (mode === 'managed' && root.mode === 'managed');
  };

  /**
   * Writes the song's .lrc (`<name>.lrc` beside it) through a temp file the scanner knows to
   * skip. An existing one (any case of `.lrc`) is kept, unless `replace`: then it goes to the
   * trash, but only once the new one is on disk (ADR-463). Returns the new file's signature,
   * null when nothing was to be written, or why the write failed.
   */
  async function writeLrc(
    t: TrackRow,
    lyrics: Lyrics,
    replace: boolean,
  ): Promise<Result<string | null>> {
    const root = deps.root(t.rootId);
    if (!root || !writable(root)) return ok(null);
    let tmp: string | null = null;
    let trashed = false;
    try {
      const rootReal = await realpath(root.path);
      const dir = await realpath(dirname(join(root.path, ...t.rel.split('/'))));
      const stem = basename(t.rel).replace(/\.[^.]*$/, '');
      const name = `${stem}.lrc`;
      if (!isInside(join(dir, name), rootReal)) return ok(null);
      // Compared without case: on NTFS and APFS `song.lrc` is the file `Song.lrc` would replace.
      // Only this song's own sidecar (same stem) is ever trashed; any other stops the write.
      const existing = (await readdir(dir)).filter(
        (n) => extensionOf(n) === '.lrc' && n.slice(0, -4).toLowerCase() === stem.toLowerCase(),
      );
      if (existing.length > 0 && (!replace || existing.some((n) => n.slice(0, -4) !== stem)))
        return ok(null);
      const target = join(dir, name);
      tmp = join(dir, `${TEMP_FILE_PREFIX}${randomUUID()}-${name}`);
      const fh = await open(tmp, 'wx', 0o644);
      try {
        await fh.writeFile(toLrc(lyrics));
        await fh.sync();
      } finally {
        await fh.close();
      }
      // A rename keeps size and mtime: the signature is known before anything changes.
      const st = await stat(tmp);
      // The new file is safe on disk: only now does the old one go.
      for (const n of existing) {
        await deps.trash(join(dir, n));
        trashed = true;
      }
      await rename(tmp, target);
      tmp = null;
      // In place now: a folder that can't be synced doesn't undo the save.
      await fsyncFolder(dir).catch((e: unknown) => {
        log.warn('could not sync the folder of a new .lrc', e);
      });
      return ok(lrcSig({ size: st.size, mtimeMs: Math.floor(st.mtimeMs) }));
    } catch (e) {
      log.warn('could not write an .lrc beside a song', e);
      return err('LYRICS_FILE', trashed ? 'error.lyrics.fileTrashed' : 'error.lyrics.file');
    } finally {
      if (tmp !== null) await rm(tmp, { force: true }).catch(() => undefined);
    }
  }

  /** Stores what a write put beside the song, so the scanner sees it as already read. */
  function wrote(trackId: number, sig: string, lyrics: Lyrics): void {
    deps.sqlite.transaction(() => {
      setSig.run(sig, trackId);
      deps.store.set(trackId, { lrc: lyrics }, now());
    })();
  }

  async function lookUp(t: TrackRow & { artist: string }): Promise<void> {
    looking.add(t.id);
    try {
      const r = await deps.lrclib.get(
        { title: t.title, artist: t.artist, album: t.album, durationMs: t.durationMs },
        // Still the song the panel shows, when the request's turn comes.
        () => shown === t.id && online() === 'on',
      );
      if (!r.ok && r.error.code === SKIPPED) return;
      if (!r.ok) {
        failed.set(t.id, now());
        if (r.error.retryAfterMs !== undefined) pausedUntil = now() + r.error.retryAfterMs;
        log.info('LRCLIB did not answer', r.error.code);
        return;
      }
      failed.delete(t.id);
      if (!trackRow.get(t.id)) return; // removed meanwhile
      deps.store.set(t.id, { lrclib: r.value }, now());
      if (r.value) {
        const w = await writeLrc(t, r.value, false);
        if (w.ok && w.value !== null) wrote(t.id, w.value, r.value);
      }
    } finally {
      looking.delete(t.id);
      deps.changed(t.id);
    }
  }

  return {
    /** The lyrics a song shows now; starts an LRCLIB lookup when it may and should. */
    get(trackId: number): LyricsView {
      shown = trackId;
      const all = deps.store.get(trackId);
      const best = pickLyrics(
        all.flatMap((x) => (x.lyrics ? [{ source: x.source, lyrics: x.lyrics }] : [])),
      );
      const asked = all.find((x) => x.source === 'lrclib');
      const t = trackRow.get(trackId) as TrackRow | undefined;
      const artist = t?.artist ?? null;
      if (
        t &&
        artist &&
        online() === 'on' &&
        !best?.lyrics.synced &&
        best?.source !== 'user' &&
        (asked === undefined || now() - asked.at > ASK_AGAIN_MS) &&
        now() - (failed.get(trackId) ?? -Infinity) > RETRY_FAILED_MS &&
        now() >= pausedUntil &&
        !looking.has(trackId)
      )
        void lookUp({ ...t, artist });
      return {
        trackId,
        lyrics: best?.lyrics ?? null,
        source: best?.source ?? null,
        online: online(),
        looking: looking.has(trackId),
        failed: failed.has(trackId),
      };
    },

    /** The editor's lyrics: shown from now on, and in an .lrc beside the song where allowed. */
    async save(trackId: number, given: Lyrics): Promise<Result<void>> {
      const t = trackRow.get(trackId) as TrackRow | undefined;
      if (!t) return err('LYRICS_NO_TRACK', 'error.lyrics.noTrack');
      const lyrics = cleanLyrics(given); // the renderer is not trusted (security.md §1)
      if (!lyrics) return err('LYRICS_EMPTY', 'error.lyrics.empty');
      deps.store.set(trackId, { user: lyrics }, now());
      const w = await writeLrc(t, lyrics, true);
      if (w.ok && w.value !== null) wrote(trackId, w.value, lyrics);
      deps.changed(trackId);
      // Renderer-run commands drop their result: a failed file is said in a notice.
      if (!w.ok) {
        deps.notify({ level: 'error', messageKey: w.error.messageKey });
        return w;
      }
      deps.notify({
        level: 'info',
        messageKey: w.value === null ? 'notice.lyrics.saved' : 'notice.lyrics.savedFile',
      });
      return ok(undefined);
    },
  };
}

export type LyricsService = ReturnType<typeof createLyrics>;
