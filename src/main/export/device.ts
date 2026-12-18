// Device sync (phase-5 §5.4, ADR-346): the chosen playlists go to a folder (a USB stick, a
// phone's mount) with an M3U8 each, its paths relative to that folder. Files keep their format,
// or become MP3 at a bitrate through ffmpeg, run like the fallback transcode (ADR-255): the source
// is vetted first (real path inside its library folder, first bytes fit its extension), and
// ffmpeg gets -nostdin, -protocol_whitelist file,pipe and the demuxer for the extension. Cover art
// is stream-copied, never decoded. MP3 tags can be written as ID3v2.3 for older players.
//
// Incremental: SYNC_STATE_FILE in the folder records what each track was written as, so the next
// sync writes only what is new or changed. Containment: names come from the naming templates
// through the sanitizer, each folder is made one at a time and realpath-checked inside the chosen
// folder, and a file is only ever replaced when the record says this sync wrote it.
import { randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm } from 'node:fs/promises';
import { basename, extname, join, relative, sep } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { SYNC_STATE_FILE, TEMP_FILE_PREFIX } from '../../shared/constants';
import type { EventPayload } from '../../shared/ipc/contract';
import { pathFor, templateFor } from '../../shared/naming';
import type { PortabilityState, SyncFormat } from '../../shared/portability';
import { err, ok, type Result } from '../../shared/result';
import { fileStem, sanitizeComponent } from '../../shared/sanitize';
import { RelPathSchema } from '../../shared/scanner-protocol';
import type { SettingValue } from '../../shared/settings';
import { vet } from '../analysis/analyze';
import { onMainCommand } from '../commands/dispatcher';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import { exportFileName, m3u8 } from '../library/m3u';
import { displayPath } from '../library/service';
import { toolEnv, toolScratch } from '../tools/env';
import { fsyncFile, writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import { libraryTracks, type LibraryTrack } from './tracks';

const log = logger('sync');
const fold = (s: string): string => s.normalize('NFC').toLowerCase();
const code = (e: unknown): string | undefined => (e as NodeJS.ErrnoException | null)?.code;

const SyncStateSchema = z.object({
  version: z.literal(1),
  /** By track ID: the file written for it and what it was written from. */
  files: z.record(
    z.string().regex(/^\d+$/),
    z.object({ rel: RelPathSchema, sig: z.string().max(200) }),
  ),
  /** The playlist files written, by name. */
  playlists: z.array(z.string().max(300)).max(10_000),
});
type SyncState = z.output<typeof SyncStateSchema>;

export interface SyncPlaylist {
  name: string;
  tracks: LibraryTrack[];
}

export interface SyncOptions {
  format: SyncFormat;
  id3v23: boolean;
  templates: { album: string; singles: string };
}

export interface SyncDeps {
  userData: string;
  /** ffmpeg's path, or why it can't run. */
  ffmpeg(): Promise<Result<string>>;
  signal: AbortSignal;
  progress(p: { done: number; total: number; failed: number }): void;
}

export interface SyncResult {
  written: number;
  unchanged: number;
  failed: number;
  playlists: number;
}

/** How a file gets to the device. */
type Way = { kind: 'copy' } | { kind: 'remux' } | { kind: 'mp3'; kbps: number };

const KBPS: Record<Exclude<SyncFormat, 'original'>, number> = {
  'mp3-320': 320,
  'mp3-192': 192,
  'mp3-128': 128,
};

/** MP3 at or below the bitrate asked is copied as it is (re-encoding it only loses quality). */
export function wayFor(t: Pick<LibraryTrack, 'path' | 'bitrate'>, o: SyncOptions): Way {
  const mp3 = extname(t.path).toLowerCase() === '.mp3';
  if (o.format === 'original') return mp3 && o.id3v23 ? { kind: 'remux' } : { kind: 'copy' };
  const kbps = KBPS[o.format];
  if (mp3 && t.bitrate !== null && t.bitrate <= kbps * 1000)
    return o.id3v23 ? { kind: 'remux' } : { kind: 'copy' };
  return { kind: 'mp3', kbps };
}

/**
 * The whole ffmpeg command line for one file (tests check the threat-5 flags): audio re-encoded
 * or copied, the cover stream-copied (`?`: there may be none), tags kept, ID3v2.3 or 2.4.
 */
export function syncArgs(
  demuxer: string,
  input: string,
  out: string,
  way: Exclude<Way, { kind: 'copy' }>,
  id3v23: boolean,
  cover = true,
): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-i',
    input,
    '-map',
    '0:a:0',
    ...(cover ? ['-map', '0:v:0?', '-c:v', 'copy', '-disposition:v:0', 'attached_pic'] : []),
    '-map_metadata',
    '0',
    ...(way.kind === 'remux'
      ? ['-c:a', 'copy']
      : ['-c:a', 'libmp3lame', '-b:a', `${String(way.kbps)}k`]),
    '-id3v2_version',
    id3v23 ? '3' : '4',
    '-f',
    'mp3',
    '-y',
    out,
  ];
}

/** What a written file depends on: a change in any of these writes it again. */
const sigOf = (t: LibraryTrack, o: SyncOptions): string =>
  `${String(t.size)}:${String(Math.floor(t.mtimeMs))}:${o.format}:${o.id3v23 ? '23' : '24'}`;

async function readState(dest: string): Promise<SyncState> {
  try {
    const r = SyncStateSchema.safeParse(
      JSON.parse(await readFile(join(dest, SYNC_STATE_FILE), 'utf8')),
    );
    if (r.success) return r.data;
  } catch {
    // None yet, or damaged: every file counts as new, and none as Nusic's to replace.
  }
  return { version: 1, files: {}, playlists: [] };
}

const exists = (p: string): Promise<boolean> =>
  lstat(p).then(
    () => true,
    (e: unknown) => code(e) !== 'ENOENT',
  );

/**
 * Makes `dirs` under `root` one at a time, reusing a folder whose name differs only in case, and
 * checks each real path is inside the root (a symlink planted on the device stops the file).
 */
async function ensureDirs(root: string, dirs: readonly string[]): Promise<string | null> {
  let dir = root;
  for (const name of dirs) {
    const existing = (await readdir(dir)).find((e) => fold(e) === fold(name));
    const next = join(dir, existing ?? name);
    await mkdir(next).catch((e: unknown) => {
      if (code(e) !== 'EEXIST') throw e;
    });
    const real = await realpath(next);
    if (!isInside(real, root)) return null;
    dir = real;
  }
  return dir;
}

/** Syncs `playlists` to `dest`. Fails only when the folder can't be used; files fail one by one. */
export async function syncToFolder(
  dest: string,
  playlists: readonly SyncPlaylist[],
  o: SyncOptions,
  deps: SyncDeps,
): Promise<Result<SyncResult>> {
  const root = await realpath(dest).catch(() => null);
  if (root === null) return err('SYNC_NO_FOLDER', 'error.sync.noFolder');
  const state = await readState(root);
  const ours = new Set(Object.values(state.files).map((f) => fold(f.rel)));

  // Every track once, each with the path it gets: the one it had if that still fits.
  const tracks = new Map<number, LibraryTrack>();
  for (const p of playlists) for (const t of p.tracks) tracks.set(t.id, t);
  const taken = new Set<string>();
  const planned = new Map<number, { rel: string; dirs: string[]; name: string }>();
  for (const t of tracks.values()) {
    const ext = o.format === 'original' ? extname(t.path).slice(1).toLowerCase() : 'mp3';
    const where = pathFor(t.info, templateFor(t.info, o.templates.album, o.templates.singles));
    const dirs = where.dirs.map((d) => sanitizeComponent(d));
    const stem = fileStem(where.stem, ext);
    const prev = state.files[String(t.id)]?.rel;
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? `${stem}.${ext}` : `${stem} (${String(n)}).${ext}`;
      const rel = [...dirs, name].join('/');
      if (taken.has(fold(rel))) continue;
      // A file Nusic didn't write is never replaced; one written for another track waits its turn.
      const mine = prev !== undefined && fold(prev) === fold(rel);
      if (!mine && (ours.has(fold(rel)) || (await exists(join(root, ...dirs, name))))) continue;
      taken.add(fold(rel));
      planned.set(t.id, { rel, dirs, name });
      break;
    }
  }

  const ffmpeg = { path: null as string | null };
  const files: SyncState['files'] = { ...state.files };
  const result: SyncResult = { written: 0, unchanged: 0, failed: 0, playlists: 0 };
  const total = tracks.size;
  const report = (): void => {
    deps.progress({
      done: result.written + result.unchanged + result.failed,
      total,
      failed: result.failed,
    });
  };
  for (const t of tracks.values()) {
    if (deps.signal.aborted) break;
    const plan = planned.get(t.id);
    const sig = sigOf(t, o);
    const prev = state.files[String(t.id)];
    if (!plan) result.failed++;
    else if (
      prev &&
      fold(prev.rel) === fold(plan.rel) &&
      prev.sig === sig &&
      (await exists(join(root, ...prev.rel.split('/'))))
    )
      result.unchanged++;
    else {
      const rel = await writeOne(t, plan, prev?.rel, root, o, deps, ffmpeg).catch((e: unknown) => {
        log.warn('sync of a file failed', e);
        return null;
      });
      if (rel !== null) {
        files[String(t.id)] = { rel, sig };
        result.written++;
      } else result.failed++;
    }
    report();
  }

  // One M3U8 per playlist at the top of the folder, with the songs that are there.
  const there = (t: LibraryTrack): boolean =>
    planned.has(t.id) && files[String(t.id)]?.sig === sigOf(t, o);
  const written: string[] = [];
  const names = new Set<string>();
  for (const p of playlists) {
    if (deps.signal.aborted) break;
    const base = exportFileName(p.name).slice(0, -'.m3u8'.length);
    let file = '';
    for (let n = 1; n < 1000; n++) {
      const name = n === 1 ? `${base}.m3u8` : `${base} (${String(n)}).m3u8`;
      if (names.has(fold(name))) continue;
      // Someone else's playlist file by that name stays as it is.
      if (!state.playlists.some((x) => fold(x) === fold(name)) && (await exists(join(root, name))))
        continue;
      file = name;
      break;
    }
    if (file === '') continue;
    names.add(fold(file));
    const rows = p.tracks.filter(there).map((t) => ({
      root,
      relPath: files[String(t.id)]?.rel ?? null,
      title: t.info.title,
      artist: t.info.artists.join(', '),
      durationMs: t.durationMs,
    }));
    await writeFileAtomic(join(root, file), m3u8(p.name, rows, root).text, 0o644);
    written.push(file);
    result.playlists++;
  }
  await writeFileAtomic(
    join(root, SYNC_STATE_FILE),
    JSON.stringify({
      version: 1,
      files,
      playlists: [...new Set([...state.playlists, ...written])],
    } satisfies SyncState),
    0o644,
  );
  return ok(result);
}

/**
 * One file, to a temp name beside its place, flushed, then renamed into it. Its path relative to
 * the folder as written (a folder already there may differ in case), or null when it failed.
 */
async function writeOne(
  t: LibraryTrack,
  plan: { dirs: string[]; name: string },
  prevRel: string | undefined,
  root: string,
  o: SyncOptions,
  deps: SyncDeps,
  ffmpeg: { path: string | null },
): Promise<string | null> {
  // The source's real path inside its library folder and its first bytes, before any tool.
  const vetted = await vet({ path: t.path, root: t.root });
  if (!vetted.ok) return null;
  const dir = await ensureDirs(root, plan.dirs);
  if (dir === null) {
    log.warn('a device folder resolves outside the sync folder; the file was skipped');
    return null;
  }
  const target = join(dir, plan.name);
  const rel = relative(root, target).split(sep).join('/');
  // Someone else's file where a folder of another case led: left alone.
  if (fold(rel) !== fold(prevRel ?? '') && (await exists(target))) return null;
  // A symlink where the file goes is never followed: rename replaces the link itself.
  const tmp = join(dir, `${TEMP_FILE_PREFIX}${randomUUID()}-${basename(plan.name)}`);
  try {
    const way = wayFor(t, o);
    if (way.kind === 'copy') await copyFile(vetted.value.real, tmp);
    else {
      if (ffmpeg.path === null) {
        const found = await deps.ffmpeg();
        if (!found.ok) return null;
        ffmpeg.path = found.value;
      }
      let done = await transcode(ffmpeg.path, vetted.value, tmp, way, o.id3v23, true, deps);
      // A cover stream the MP3 muxer can't take: the song goes without it.
      if (!done && !deps.signal.aborted)
        done = await transcode(ffmpeg.path, vetted.value, tmp, way, o.id3v23, false, deps);
      if (!done) return null;
    }
    await fsyncFile(tmp);
    await rename(tmp, target);
    return rel;
  } finally {
    await rm(tmp, { force: true }).catch(() => undefined);
  }
}

async function transcode(
  ffmpeg: string,
  src: { real: string; demuxer: string },
  out: string,
  way: Exclude<Way, { kind: 'copy' }>,
  id3v23: boolean,
  cover: boolean,
  deps: SyncDeps,
): Promise<boolean> {
  const kept: string[] = [];
  const scratch = await toolScratch(deps.userData);
  const run = runTool(ffmpeg, syncArgs(src.demuxer, src.real, out, way, id3v23, cover), {
    cwd: scratch,
    env: toolEnv({ userData: deps.userData, tmpDir: scratch, toolDirs: [] }),
    signal: deps.signal,
    totalMs: 30 * 60_000,
    onLine: (line, stream) => {
      if (stream === 'err') {
        kept.push(line);
        if (kept.length > 5) kept.shift();
      }
    },
  });
  const { code: exit, ending } = await run.done;
  if (ending === 'exit' && exit === 0) return true;
  for (const l of kept) logLine(basename(ffmpeg), l);
  if (ending !== 'exit') log.warn('sync transcode stopped', ENDINGS[ending].code);
  await rm(out, { force: true });
  return false;
}

export interface DeviceSyncDeps {
  sqlite: Database.Database;
  userData: string;
  ffmpeg(): Promise<Result<string>>;
  /** Main's native folder picker; null when cancelled. */
  pickFolder(): Promise<string | null>;
  /** The library's active folders: a device folder may not overlap one. */
  libraryRoots(): string[];
  /** A playlist's name and songs, in order (null where a song is gone). */
  playlist(id: number): Promise<{ name: string; trackIds: (number | null)[] } | null>;
  setting<Id extends 'sync.destination' | 'sync.playlists' | 'sync.format' | 'sync.id3v23'>(
    id: Id,
  ): SettingValue<Id>;
  setDestination(path: string): Promise<Result<unknown>>;
  templates(): { album: string; singles: string };
  notify(n: EventPayload<'app.notice'>): void;
  changed(): void;
  now?: () => number;
}

export interface DeviceSync {
  state(): PortabilityState['sync'];
  /** The sync running now, if any (tests). */
  idle(): Promise<void>;
  stop(): void;
}

export function createDeviceSync(d: DeviceSyncDeps): DeviceSync {
  const now = d.now ?? Date.now;
  let running: { done: number; total: number; failed: number } | null = null;
  let last: NonNullable<PortabilityState['sync']['last']> | null = null;
  let current: Promise<void> = Promise.resolve();
  let stop: AbortController | null = null;

  /** The device folder, picked natively; never inside or around a library folder. */
  async function choose(): Promise<Result<string | null>> {
    const picked = await d.pickFolder();
    if (picked === null) return ok(null);
    const real = await realpath(picked).catch(() => null);
    if (real === null) return err('SYNC_NO_FOLDER', 'error.sync.noFolder');
    for (const r of d.libraryRoots()) {
      const lib = await realpath(r).catch(() => r);
      if (lib === real || isInside(real, lib) || isInside(lib, real))
        return err('SYNC_IN_LIBRARY', 'error.sync.inLibrary');
    }
    const set = await d.setDestination(real);
    if (!set.ok) return set;
    d.changed();
    return ok(real);
  }

  onMainCommand('sync.chooseFolder', async () => {
    const r = await choose();
    return r.ok ? ok({}) : r;
  });
  onMainCommand('sync.cancel', () => {
    stop?.abort();
  });
  onMainCommand('sync.run', async () => {
    if (running) return err('SYNC_RUNNING', 'error.sync.running');
    let dest = d.setting('sync.destination');
    if (dest === '') {
      const r = await choose();
      if (!r.ok) return r;
      if (r.value === null) return ok({});
      dest = r.value;
    }
    const lists = (
      await Promise.all(d.setting('sync.playlists').map((id) => d.playlist(id)))
    ).flatMap((p) =>
      p ? [{ name: p.name, ids: p.trackIds.filter((x): x is number => x !== null) }] : [],
    );
    if (lists.length === 0) return err('SYNC_NO_PLAYLISTS', 'error.sync.noPlaylists');
    const byId = new Map(
      libraryTracks(d.sqlite, [...new Set(lists.flatMap((l) => l.ids))]).map((t) => [t.id, t]),
    );
    const playlists = lists.map((l) => ({
      name: l.name,
      tracks: l.ids.flatMap((id) => byId.get(id) ?? []),
    }));
    const controller = new AbortController();
    stop = controller;
    running = { done: 0, total: byId.size, failed: 0 };
    d.changed();
    const options = {
      format: d.setting('sync.format'),
      id3v23: d.setting('sync.id3v23'),
      templates: d.templates(),
    };
    current = syncToFolder(dest, playlists, options, {
      userData: d.userData,
      ffmpeg: () => d.ffmpeg(),
      signal: controller.signal,
      progress: (p) => {
        running = p;
        d.changed();
      },
    })
      .then((r) => {
        if (!r.ok) {
          d.notify({ level: 'error', messageKey: r.error.messageKey });
          return;
        }
        last = { at: now(), ...r.value };
        d.notify({
          level: r.value.failed > 0 ? 'warning' : 'info',
          messageKey: controller.signal.aborted
            ? 'notice.sync.canceled'
            : r.value.failed > 0
              ? 'notice.sync.doneSome'
              : 'notice.sync.done',
          params: { count: r.value.written, written: r.value.written, failed: r.value.failed },
        });
      })
      .catch((e: unknown) => {
        log.error('device sync failed', e);
        d.notify({ level: 'error', messageKey: 'error.sync.failed' });
      })
      .finally(() => {
        running = null;
        stop = null;
        d.changed();
      });
    return ok({});
  });

  return {
    state: () => {
      const dest = d.setting('sync.destination');
      return { destination: dest === '' ? null : displayPath(dest), running, last };
    },
    idle: () => current,
    stop: () => stop?.abort(),
  };
}
