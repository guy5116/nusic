// Watch folders (phase-5 §5.4, ADR-340): folders outside the library, such as ~/Downloads, whose
// new songs Nusic offers to import. Only a rule the user set ("import new songs at once")
// imports without asking. Importing copies: the file in the watch folder is never moved, changed
// or deleted. Before anything reads a file, its real path must be inside the folder and its first
// bytes must fit its extension (security.md threats 4 and 5). Its tags are read by the scanner
// utility from a copy in staging, never in main; the copy is then filed by the naming templates
// into the managed folder and indexed, as a download is.
import { randomBytes, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, realpath, rm, stat, statfs } from 'node:fs/promises';
import { basename, extname, join } from 'node:path';
import { watch as chokidar } from 'chokidar';
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import { pathFor, templateFor, type TrackInfo } from '../../shared/naming';
import type { PortabilityState, WatchFolder } from '../../shared/portability';
import { WATCH_FOLDERS_MAX } from '../../shared/portability';
import { err, ok, type Result } from '../../shared/result';
import {
  isAudioName,
  isSkippedFileName,
  isTrackExt,
  ScannerMessageSchema,
  ScanRecordSchema,
  type ScanRecord,
  type Tags,
} from '../../shared/scanner-protocol';
import { vet } from '../analysis/analyze';
import { onMainCommand } from '../commands/dispatcher';
import { fileInto } from '../downloads/filing';
import type { JsonFile } from '../player/session';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import type { ScannerChild } from './scan';
import { displayPath } from './service';
import { splitArtists } from './text';

const log = logger('watch-folders');
/** New offers are told in one notice per folder after this quiet time. */
const NOTICE_MS = 3000;
/** The scanner gets this long to read one file's tags. */
const TAGS_MS = 60_000;
/** Files handled per folder that are remembered (imported or dismissed). */
const HANDLED_MAX = 2000;
/** Songs waiting at once, across folders (the commands take at most this many IDs). */
const OFFERS_MAX = 1000;
/** The page lists this many of them, so the list needs no virtualizing (CLAUDE.md). */
const OFFERS_SHOWN = 200;
/** Results after which a song is not offered again: imported, or never importable. */
const FINAL = new Set(['OK', 'WATCH_NOT_AUDIO', 'SECURITY_PATH']);

/** Per folder, the files the user imported or dismissed: `name␀size␀mtime`. */
export const HandledSchema = z.record(
  z.string().regex(/^[0-9a-f]{8}$/),
  z.array(z.string().max(5000)).max(HANDLED_MAX),
);
export type Handled = z.output<typeof HandledSchema>;

interface Offer {
  id: string;
  folderId: string;
  name: string;
  size: number;
  key: string;
  importing: boolean;
}

export interface WatchDeps {
  folders(): WatchFolder[];
  saveFolders(list: WatchFolder[]): Promise<Result<unknown>>;
  handled: JsonFile<Handled>;
  /** Main's native folder picker; null when cancelled. */
  pickFolder(): Promise<string | null>;
  /** The library's active folders: a watch folder may not overlap one. */
  libraryRoots(): string[];
  /** Where imports are filed: the managed (or portable) folder. */
  managedRoot(): { id: number; path: string } | undefined;
  /** userData/staging: each import copies its file into a folder of its own there. */
  staging: string;
  /** Tags of the audio files in `dir`, read by the scanner utility. */
  readTags(dir: string): Promise<ScanRecord[]>;
  /** Indexes a file just filed; its track ID, or null. */
  index(rootId: number, rel: string): Promise<number | null>;
  templates(): { album: string; singles: string };
  /** Free space each disk keeps (`downloads.diskFloorMb`). */
  floorBytes(): number;
  notify(n: EventPayload<'app.notice'>): void;
  changed(): void;
  now?: () => number;
  /** Calls `onFile` with each file added or changed at the folder's top level; a stop function. */
  watch?: (dir: string, onFile: (path: string) => void) => () => void;
}

export interface WatchFolders {
  /** Watches every folder and offers what arrived while Nusic was closed. */
  start(): Promise<void>;
  stop(): void;
  state(): PortabilityState['watch'];
  /** Imports finished (tests). */
  idle(): Promise<void>;
}

/** Runs the scanner utility on one folder and keeps its records: the tags of the files in it. */
export function readTagsWith(
  spawn: () => ScannerChild,
  timeoutMs = TAGS_MS,
): (dir: string) => Promise<ScanRecord[]> {
  return (dir) =>
    new Promise((resolve) => {
      const child = spawn();
      const records: ScanRecord[] = [];
      let ended = false;
      const end = (): void => {
        if (ended) return;
        ended = true;
        clearTimeout(timer);
        child.kill();
        resolve(records);
      };
      const timer = setTimeout(end, timeoutMs);
      child.on('message', (raw) => {
        const m = ScannerMessageSchema.safeParse(raw);
        if (!m.success) {
          end();
          return;
        }
        if (m.data.t === 'batch')
          for (const r of m.data.records) {
            const rec = ScanRecordSchema.safeParse(r);
            if (rec.success) records.push(rec.data);
          }
        if (m.data.t === 'done') end();
      });
      child.on('exit', end);
      child.postMessage({ t: 'scan', root: dir, known: [], isolate: [], art: [], covers: [] });
    });
}

/** Filing's view of a file's tags (naming.md §1); the file's name stands in for a missing title. */
export function trackInfoOf(tags: Tags, stem: string): TrackInfo {
  const credits = (tags.artists.length > 1 ? tags.artists : [tags.artist ?? '']).flatMap(
    splitArtists,
  );
  return {
    title: tags.title ?? stem,
    artists: credits.map((c) => c.name),
    album: tags.album,
    albumArtists: tags.albumArtist ? [tags.albumArtist] : [],
    track: tags.trackNo,
    trackTotal: tags.trackTotal,
    disc: tags.discNo,
    discTotal: tags.discTotal,
    year: tags.year,
    genres: tags.genres,
  };
}

const keyOf = (name: string, size: number, mtimeMs: number): string =>
  `${name}\0${String(size)}\0${String(Math.floor(mtimeMs))}`;

function chokidarWatch(dir: string, onFile: (path: string) => void): () => void {
  const w = chokidar(dir, {
    ignoreInitial: true,
    depth: 0, // ponytail: the folder's own files only; subfolders if downloads land in them
    followSymlinks: false,
    // A browser renames its partial download when done; this waits for copies to settle too.
    awaitWriteFinish: { stabilityThreshold: 2000, pollInterval: 500 },
    ignored: (p, s) => (s?.isFile() ?? false) && !isAudioName(p),
  });
  w.on('add', onFile);
  w.on('change', onFile);
  w.on('error', (e: unknown) => {
    log.warn('watch folder error', (e as NodeJS.ErrnoException).code ?? 'unknown');
  });
  return () => void w.close();
}

export function createWatchFolders(deps: WatchDeps): WatchFolders {
  const now = deps.now ?? Date.now;
  const watchDir = deps.watch ?? chokidarWatch;
  const offers = new Map<string, Offer>();
  const stops = new Map<string, () => void>();
  const available = new Map<string, boolean>();
  let handled: Handled = {};
  let queue: Promise<void> = Promise.resolve();
  const fresh = new Map<string, number>();
  let noticeTimer: NodeJS.Timeout | undefined;

  const folderById = (id: string): WatchFolder | undefined =>
    deps.folders().find((f) => f.id === id);

  function remember(folderId: string, key: string): void {
    const list = (handled[folderId] ??= []);
    if (!list.includes(key)) list.push(key);
    if (list.length > HANDLED_MAX) list.splice(0, list.length - HANDLED_MAX);
    deps.handled.write(handled);
  }

  /** One notice per folder for the songs offered in the last few seconds. */
  function tell(folder: WatchFolder): void {
    fresh.set(folder.id, (fresh.get(folder.id) ?? 0) + 1);
    clearTimeout(noticeTimer);
    noticeTimer = setTimeout(() => {
      for (const [id, count] of fresh) {
        const f = folderById(id);
        if (f)
          deps.notify({
            level: 'info',
            messageKey: 'notice.watch.offered',
            params: { count, folder: basename(f.path) || f.path },
          });
      }
      fresh.clear();
    }, NOTICE_MS);
    noticeTimer.unref();
  }

  /** A file at the folder's top level: offered (or imported, by the folder's rule) when new. */
  async function consider(folder: WatchFolder, path: string): Promise<void> {
    const name = basename(path);
    if (!isTrackExt(extname(name).toLowerCase()) || isSkippedFileName(name)) return;
    const st = await stat(path).catch(() => null);
    // A copy or an unzipped file keeps its source's mtime: when it arrived is the latest time.
    if (!st?.isFile() || Math.max(st.mtimeMs, st.ctimeMs, st.birthtimeMs) < folder.since) return;
    const key = keyOf(name, st.size, st.mtimeMs);
    if (handled[folder.id]?.includes(key)) return;
    const current = deps.folders().find((f) => f.id === folder.id);
    if (!current) return; // removed meanwhile
    const same = [...offers.values()].find((o) => o.folderId === folder.id && o.name === name);
    if (same?.importing || (!same && offers.size >= OFFERS_MAX)) return;
    if (same) offers.delete(same.id); // the file changed: offered again as it is now
    const offer: Offer = {
      id: randomBytes(6).toString('hex'),
      folderId: folder.id,
      name,
      size: st.size,
      key,
      importing: false,
    };
    offers.set(offer.id, offer);
    deps.changed();
    if (current.auto) enqueue([offer]);
    else if (!same) tell(current);
  }

  /** Reads the folder's top level: songs that arrived while Nusic was closed. */
  async function sweep(folder: WatchFolder): Promise<void> {
    const names = await readdir(folder.path).catch(() => null);
    available.set(folder.id, names !== null);
    if (names === null) return;
    // Forget files that are gone, so the list stays as long as the folder.
    const present = new Set(names);
    const kept = (handled[folder.id] ?? []).filter((k) => present.has(k.split('\0')[0] ?? ''));
    if (kept.length !== (handled[folder.id]?.length ?? 0)) {
      handled[folder.id] = kept;
      deps.handled.write(handled);
    }
    for (const n of names) await consider(folder, join(folder.path, n));
  }

  function follow(folder: WatchFolder): void {
    if (stops.has(folder.id)) return;
    stops.set(
      folder.id,
      watchDir(folder.path, (p) => void consider(folder, p)),
    );
    void sweep(folder).then(() => {
      deps.changed();
    });
  }

  function unfollow(id: string): void {
    stops.get(id)?.();
    stops.delete(id);
    available.delete(id);
    for (const o of [...offers.values()])
      if (o.folderId === id && !o.importing) offers.delete(o.id);
    handled = Object.fromEntries(Object.entries(handled).filter(([k]) => k !== id));
    deps.handled.write(handled);
  }

  /** Copies, tags, files and indexes one song; the file in the watch folder stays as it was. */
  async function importOne(offer: Offer): Promise<Result<number>> {
    const folder = folderById(offer.folderId);
    if (!folder) return err('WATCH_GONE', 'error.watch.gone');
    const root = deps.managedRoot();
    if (!root) return err('NO_MANAGED_FOLDER', 'error.download.noManagedFolder');
    // The real path inside the watch folder and the right first bytes, before anything reads it.
    const vetted = await vet({ path: join(folder.path, offer.name), root: folder.path });
    if (!vetted.ok)
      return vetted.error.code === 'ANALYSIS_UNSUPPORTED'
        ? err('WATCH_NOT_AUDIO', 'error.watch.notAudio')
        : vetted.error.code === 'SECURITY_PATH'
          ? vetted
          : err('WATCH_UNREADABLE', 'error.watch.unreadable');
    const st = await stat(vetted.value.real).catch(() => null);
    if (!st || keyOf(offer.name, st.size, st.mtimeMs) !== offer.key)
      return err('WATCH_CHANGED', 'error.watch.changed'); // offered again by the watcher
    const ext = extname(offer.name).slice(1).toLowerCase();
    const dir = join(deps.staging, `watch-${randomUUID()}`);
    try {
      await mkdir(dir, { recursive: true });
      // Room for the copy in staging and in the library, above the disk's floor.
      for (const d of [dir, root.path]) {
        const disk = await statfs(d);
        if (disk.bavail * disk.bsize - deps.floorBytes() < st.size)
          return err('DISK_FULL', 'error.download.diskFull');
      }
      const staged = join(dir, `track.${ext}`); // an ID-like name, as tools get (ADR-004)
      await copyFile(vetted.value.real, staged, constants.COPYFILE_EXCL);
      // The bytes the scanner reads are the copy's: they are checked again.
      const copy = await vet({ path: staged, root: dir });
      if (!copy.ok) return err('WATCH_CHANGED', 'error.watch.changed');
      const [record] = await deps.readTags(dir);
      if (!record?.tags) return err('WATCH_NOT_AUDIO', 'error.watch.notAudio');
      const info = trackInfoOf(record.tags, offer.name.slice(0, -(ext.length + 1)));
      const { album, singles } = deps.templates();
      const where = pathFor(info, templateFor(info, album, singles));
      const filed = await fileInto(root.path, where.dirs, where.stem, ext, staged);
      if (!filed.ok) return filed;
      const id = await deps.index(root.id, filed.value.rel);
      return id === null ? err('INDEX_FAILED', 'error.download.index') : ok(id);
    } catch (e) {
      log.warn('watch folder import failed', e);
      return err('WATCH_FAILED', 'error.watch.failed');
    } finally {
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** Imports run one at a time, in the order asked. */
  function enqueue(list: Offer[]): void {
    for (const o of list) o.importing = true;
    deps.changed();
    queue = queue.then(async () => {
      let imported = 0;
      for (const [i, o] of list.entries()) {
        const r = await importOne(o).catch((): Result<number> =>
          err('WATCH_FAILED', 'error.watch.failed'),
        );
        o.importing = false;
        // Without a managed folder the offers wait, told once.
        if (!r.ok && r.error.code === 'NO_MANAGED_FOLDER') {
          for (const rest of list.slice(i)) rest.importing = false;
          deps.notify({ level: 'warning', messageKey: r.error.messageKey });
          deps.changed();
          break;
        }
        const code = r.ok ? 'OK' : r.error.code;
        // Imported, or never importable: not offered again. Changed or gone: the watcher offers
        // it again as it is now. Anything else (busy, no room, a slow scanner): it stays offered.
        if (FINAL.has(code)) remember(o.folderId, o.key);
        if (FINAL.has(code) || code === 'WATCH_CHANGED' || code === 'WATCH_GONE')
          offers.delete(o.id);
        if (r.ok) imported++;
        else
          deps.notify({
            level: 'warning',
            messageKey: r.error.messageKey,
            params: { name: o.name },
          });
        deps.changed();
      }
      if (imported > 0)
        deps.notify({
          level: 'info',
          messageKey: 'notice.watch.imported',
          params: { count: imported },
        });
    });
  }

  const pick = (ids: string[] | undefined): Offer[] =>
    (ids ?? [...offers.keys()]).flatMap((id) => {
      const o = offers.get(id);
      return o && !o.importing ? [o] : [];
    });

  onMainCommand('watch.addFolder', async () => {
    const list = deps.folders();
    if (list.length >= WATCH_FOLDERS_MAX) return err('WATCH_TOO_MANY', 'error.watch.tooMany');
    const chosen = await deps.pickFolder();
    if (chosen === null) return ok({});
    const real = await realpath(chosen).catch(() => null);
    if (real === null || !(await stat(real)).isDirectory())
      return err('ROOT_UNREADABLE', 'error.library.unreadable');
    for (const f of list) if (f.path === real) return err('WATCH_EXISTS', 'error.watch.exists');
    // Songs in a library folder are in the library already; a library inside it would be offered.
    for (const r of deps.libraryRoots()) {
      const other = await realpath(r).catch(() => r);
      if (other === real || isInside(real, other) || isInside(other, real))
        return err('WATCH_IN_LIBRARY', 'error.watch.inLibrary');
    }
    const folder: WatchFolder = {
      id: randomBytes(4).toString('hex'),
      path: real,
      auto: false,
      since: Math.floor(now()), // what is there already is not offered
    };
    const saved = await deps.saveFolders([...list, folder]);
    if (!saved.ok) return saved;
    follow(folder);
    deps.changed();
    return ok({});
  });
  onMainCommand('watch.removeFolder', async ({ id }) => {
    const list = deps.folders();
    if (!list.some((f) => f.id === id)) return err('WATCH_GONE', 'error.watch.gone');
    const saved = await deps.saveFolders(list.filter((f) => f.id !== id));
    if (!saved.ok) return saved;
    unfollow(id);
    deps.changed();
    return ok({});
  });
  onMainCommand('watch.setAuto', async ({ id, auto }) => {
    const list = deps.folders();
    if (!list.some((f) => f.id === id)) return err('WATCH_GONE', 'error.watch.gone');
    const saved = await deps.saveFolders(list.map((f) => (f.id === id ? { ...f, auto } : f)));
    if (!saved.ok) return saved;
    // Turning the rule on imports what is waiting there: the user just asked for exactly that.
    if (auto) {
      const waiting = [...offers.values()].filter((o) => o.folderId === id && !o.importing);
      if (waiting.length > 0) enqueue(waiting);
    }
    deps.changed();
    return ok({});
  });
  onMainCommand('watch.import', ({ ids }) => {
    const list = pick(ids);
    if (list.length > 0) enqueue(list);
    return ok({});
  });
  onMainCommand('watch.dismiss', ({ ids }) => {
    for (const o of pick(ids)) {
      offers.delete(o.id);
      remember(o.folderId, o.key);
    }
    deps.changed();
    return ok({});
  });

  return {
    async start() {
      handled = (await deps.handled.read()) ?? {};
      for (const f of deps.folders()) follow(f);
    },
    stop() {
      clearTimeout(noticeTimer);
      for (const id of [...stops.keys()]) {
        stops.get(id)?.();
        stops.delete(id);
      }
    },
    state: () => ({
      folders: deps.folders().map((f) => ({
        id: f.id,
        name: basename(f.path) || f.path,
        path: displayPath(f.path),
        auto: f.auto,
        available: available.get(f.id) ?? true,
      })),
      // ponytail: the first 200 shown, not a virtualized list; Import all and Dismiss all reach all
      offers: [...offers.values()].slice(0, OFFERS_SHOWN).map((o) => ({
        id: o.id,
        folderId: o.folderId,
        name: o.name,
        size: o.size,
        importing: o.importing,
      })),
      waiting: offers.size,
    }),
    idle: () => queue,
  };
}
