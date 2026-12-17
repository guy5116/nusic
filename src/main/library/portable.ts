// The portable library (phase-5 §5.4, ADR-342–345): the database and covers live in
// `<library>/.nusic/`, track paths are relative to the library folder with `/` separators, and
// the folder's own path is set afresh each time it is opened, so the same library works from
// another mount point, another computer or another OS.
//
// - A lock file holds the host name, the PID and a heartbeat. A lock with no heartbeat for two
//   minutes (or left by a process of this computer that is gone) is stale and is taken over only
//   after the user agrees; a live one is refused.
// - The schema guard in openDatabase refuses a library written by a newer Nusic.
// - On a network share WAL can't work, so the library uses a rollback journal with exclusive
//   locking (openDatabase's `exclusive`), and the user is told it will be slower.
// - A folder Nusic can't write (say, an NTFS volume Windows left hibernated) is opened from a
//   copy in the profile: nothing is written to the library, and the user is told how to fix it.
import { readFileSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { copyFile, mkdir, open, readFile, realpath, rm, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomBytes } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { PORTABLE_LIBRARY_DIR } from '../../shared/constants';
import { t } from '../../shared/i18n';
import { LOCK_STALE_MS } from '../../shared/portability';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('portable');

export const DB_NAME = 'library.sqlite';
export const LOCK_NAME = 'lock.json';

export const LockSchema = z.object({
  host: z.string().max(255),
  pid: z.number().int(),
  heartbeat: z.number().int(),
});
export type Lock = z.output<typeof LockSchema>;

/** This run, as its lock names it. */
export interface Me {
  host: string;
  pid: number;
}
export const thisRun = (): Me => ({ host: hostname(), pid: process.pid });

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM'; // there, but someone else's
  }
};

export type LockState =
  | { kind: 'free' }
  | { kind: 'mine' }
  | { kind: 'held'; lock: Lock }
  | { kind: 'stale'; lock: Lock };

/** What a lock found in the library means for this run. */
export function lockState(
  lock: Lock | null,
  me: Me,
  now: number,
  isAlive: (pid: number) => boolean = alive,
): LockState {
  if (!lock) return { kind: 'free' };
  if (lock.host === me.host && lock.pid === me.pid) return { kind: 'mine' };
  // ponytail: the other computer's clock is trusted; a skew of minutes reads as stale or fresh
  const gone = lock.host === me.host && !isAlive(lock.pid);
  return gone || now - lock.heartbeat >= LOCK_STALE_MS
    ? { kind: 'stale', lock }
    : { kind: 'held', lock };
}

/** The lock in `dataDir`; a damaged one reads as stale from an unknown host. */
export async function readLock(dataDir: string): Promise<Lock | null> {
  let text: string;
  try {
    text = await readFile(join(dataDir, LOCK_NAME), 'utf8');
  } catch {
    return null;
  }
  try {
    return LockSchema.parse(JSON.parse(text));
  } catch {
    return { host: '', pid: 0, heartbeat: 0 };
  }
}

export const writeLock = (dataDir: string, me: Me, now: number): Promise<void> =>
  writeFileAtomic(
    join(dataDir, LOCK_NAME),
    JSON.stringify({ host: me.host, pid: me.pid, heartbeat: now }),
    0o644,
  );

/** Removes the lock if it is still this run's. Synchronous: it runs as the app quits. */
export function releaseLock(dataDir: string, me: Me): void {
  const file = join(dataDir, LOCK_NAME);
  try {
    const lock = LockSchema.parse(JSON.parse(readFileSync(file, 'utf8')));
    if (lock.host === me.host && lock.pid === me.pid) rmSync(file, { force: true });
  } catch {
    // Gone, or not this run's to remove.
  }
}

/**
 * Whether Nusic can write in `dir`: a file is made and removed. `access` misses a volume mounted
 * read-only on some systems, and a hibernated NTFS volume is one.
 */
export async function writable(dir: string): Promise<boolean> {
  const probe = join(dir, `.write-test-${randomBytes(6).toString('hex')}`);
  try {
    await (await open(probe, 'wx')).close();
    await rm(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

export interface PortableOpen {
  /** The library folder (real path) and its `.nusic` folder. */
  folder: string;
  dataDir: string;
  /** The database to open: the library's own, or a copy in the profile when read-only. */
  dbFile: string;
  backupsDir: string;
  coversDir: string;
  readOnly: boolean;
  network: boolean;
}

export interface PrepareOptions {
  me: Me;
  now: number;
  /** Where a read-only library's copy goes (in the profile). */
  snapshotDir: string;
  isNetwork(path: string): Promise<boolean>;
  /** Asks the user natively whether to take over a stale lock. */
  takeOver(lock: Lock): Promise<boolean>;
}

/**
 * Checks a portable library folder and claims it for this run: the folder and its `.nusic` are
 * there, the lock is free (or stale and the user agreed), and the database to open is chosen.
 * Errors carry the other computer's name as `detail` for a live lock.
 */
export async function preparePortable(
  folder: string,
  o: PrepareOptions,
): Promise<Result<PortableOpen>> {
  const real = await realpath(folder).catch(() => null);
  const dataDir = real === null ? null : join(real, PORTABLE_LIBRARY_DIR);
  if (real === null || dataDir === null || !(await stat(dataDir).catch(() => null))?.isDirectory())
    return err('PORTABLE_MISSING', 'error.portable.missing');
  const own = join(dataDir, DB_NAME);
  const network = await o.isNetwork(real);
  if (!(await writable(dataDir))) {
    // Nothing may be written there, the lock included: a copy opens instead (ADR-344).
    if (!(await stat(own).catch(() => null))?.isFile())
      return err('PORTABLE_READ_ONLY_EMPTY', 'error.portable.readOnlyEmpty');
    await rm(o.snapshotDir, { recursive: true, force: true });
    await mkdir(o.snapshotDir, { recursive: true });
    const copy = join(o.snapshotDir, DB_NAME);
    await copyFile(own, copy);
    // Changes Windows never checkpointed before it hibernated are in the WAL: they come along.
    await copyFile(`${own}-wal`, `${copy}-wal`).catch(() => undefined);
    log.warn('portable library folder is read-only; opened a copy');
    return ok({
      folder: real,
      dataDir,
      dbFile: copy,
      backupsDir: join(o.snapshotDir, 'backups'),
      coversDir: join(dataDir, 'covers'),
      readOnly: true,
      network,
    });
  }
  const state = lockState(await readLock(dataDir), o.me, o.now);
  if (state.kind === 'held')
    return err('PORTABLE_LOCKED', 'error.portable.locked', state.lock.host);
  if (state.kind === 'stale' && !(await o.takeOver(state.lock)))
    return err('PORTABLE_LOCKED', 'error.portable.locked', state.lock.host);
  await writeLock(dataDir, o.me, o.now);
  return ok({
    folder: real,
    dataDir,
    dbFile: own,
    backupsDir: join(dataDir, 'backups'),
    coversDir: join(dataDir, 'covers'),
    readOnly: false,
    network,
  });
}

/**
 * Points the library's portable folder at where the library is now, so every track resolves
 * there; a new library gets its folder. Track paths are relative, so nothing else changes.
 */
export function bindPortableRoot(sqlite: Database.Database, folder: string, now: number): number {
  return sqlite.transaction(() => {
    const id = sqlite
      .prepare("SELECT min(id) FROM library_roots WHERE mode = 'portable'")
      .pluck()
      .get() as number | null;
    if (id === null)
      return Number(
        sqlite
          .prepare("INSERT INTO library_roots (path, mode, added_at) VALUES (?, 'portable', ?)")
          .run(folder, now).lastInsertRowid,
      );
    // A portable library has no other folder (library.addFolder refuses one, ADR-342), so no
    // other row can hold this path.
    sqlite
      .prepare('UPDATE library_roots SET path = ?, removed_at = NULL WHERE id = ?')
      .run(folder, id);
    return id;
  })();
}

export interface PortableCommandDeps {
  /** The portable library this run opened, if any. */
  current: PortableOpen | null;
  pickFolder(): Promise<string | null>;
  /** A native yes/no question; true for yes. */
  confirm(q: { message: string; detail: string; yes: string }): Promise<boolean>;
  /** Saves `library.portablePath` ('' for the profile's library). */
  choose(folder: string): Promise<Result<unknown>>;
  /** Quits and starts again, into the library chosen. */
  restart(): void;
}

/** The folder picked, or its parent when the user picked the `.nusic` folder itself. */
async function libraryFolder(picked: string): Promise<string | null> {
  const real = await realpath(picked).catch(() => null);
  if (real === null) return null;
  return basename(real) === PORTABLE_LIBRARY_DIR ? dirname(real) : real;
}

/** Create, open and leave a portable library: each asks natively, then restarts (ADR-342). */
export function registerPortableCommands(d: PortableCommandDeps): void {
  const restartInto = async (
    folder: string,
    q: { message: string; detail: string; yes: string },
  ): Promise<Result<object>> => {
    if (!(await d.confirm(q))) return ok({});
    const set = await d.choose(folder);
    if (!set.ok) return set;
    d.restart();
    return ok({});
  };
  onMainCommand('library.createPortable', async () => {
    const picked = await d.pickFolder();
    if (picked === null) return ok({});
    const folder = await libraryFolder(picked);
    if (folder === null) return err('ROOT_UNREADABLE', 'error.library.unreadable');
    const dataDir = join(folder, PORTABLE_LIBRARY_DIR);
    if ((await stat(join(dataDir, DB_NAME)).catch(() => null))?.isFile())
      return err('PORTABLE_EXISTS', 'error.portable.exists');
    const go = await d.confirm({
      message: t('dialog.portableCreate.message', { name: basename(folder) }),
      detail: t('dialog.portableCreate.detail'),
      yes: t('dialog.portableCreate.yes'),
    });
    if (!go) return ok({});
    const made = await mkdir(dataDir, { recursive: true }).then(
      () => writable(dataDir),
      () => false,
    );
    if (!made) return err('PORTABLE_CANT_CREATE', 'error.portable.cantCreate');
    const set = await d.choose(folder);
    if (!set.ok) return set;
    d.restart();
    return ok({});
  });
  onMainCommand('library.openPortable', async () => {
    const picked = await d.pickFolder();
    if (picked === null) return ok({});
    const folder = await libraryFolder(picked);
    if (
      folder === null ||
      !(await stat(join(folder, PORTABLE_LIBRARY_DIR, DB_NAME)).catch(() => null))?.isFile()
    )
      return err('PORTABLE_NOT_LIBRARY', 'error.portable.notLibrary');
    return restartInto(folder, {
      message: t('dialog.portableOpen.message', { name: basename(folder) }),
      detail: t('dialog.portableOpen.detail'),
      yes: t('dialog.portableOpen.yes'),
    });
  });
  onMainCommand('library.useLocal', () =>
    d.current === null
      ? ok({})
      : restartInto('', {
          message: t('dialog.portableLeave.message'),
          detail: t('dialog.portableLeave.detail'),
          yes: t('dialog.portableLeave.yes'),
        }),
  );
}

/**
 * Rewrites the lock every beat while the library is open. If another computer took it over
 * (this one slept past the stale limit), `lost` is called once and the beats stop. A beat still
 * writing (a slow share, or a Windows rename waiting out a reader) makes the next one skip, so
 * beats never pile up on the file.
 */
export function heartbeat(
  dataDir: string,
  me: Me,
  everyMs: number,
  lost: () => void,
  now: () => number = Date.now,
): () => void {
  let beating = false;
  const timer = setInterval(() => {
    if (beating) return;
    beating = true;
    void (async () => {
      const lock = await readLock(dataDir);
      if (lock && (lock.host !== me.host || lock.pid !== me.pid)) {
        clearInterval(timer);
        log.error('another computer took over the portable library');
        lost();
        return;
      }
      await writeLock(dataDir, me, now()).catch((e: unknown) => {
        log.warn('portable library lock not refreshed', e);
      });
    })().finally(() => {
      beating = false;
    });
  }, everyMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
