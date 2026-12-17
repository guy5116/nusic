// The portable library (phase-5 §5.4, ADR-342–345): moves between mount points and OSes with its
// stats, refuses a newer schema, and never shares itself with a live run elsewhere.
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PORTABLE_LIBRARY_DIR } from '../../shared/constants';
import { LOCK_STALE_MS } from '../../shared/portability';
import { ok } from '../../shared/result';
import { dispatch } from '../commands/dispatcher';
import { APP_SCHEMA_VERSION, openDatabase } from '../db/database';
import {
  bindPortableRoot,
  DB_NAME,
  heartbeat,
  LOCK_NAME,
  lockState,
  preparePortable,
  readLock,
  registerPortableCommands,
  releaseLock,
  writeLock,
  type Lock,
  type Me,
  type PrepareOptions,
} from './portable';
import { Roots } from './roots';

const migrationsDir = join(import.meta.dirname, '../db/migrations');
const me: Me = { host: 'this-pc', pid: 4242 };
const NOW = 1_800_000_000_000;

const tmp = (): string => realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-portable-')));
const options = (over: Partial<PrepareOptions> = {}): PrepareOptions => ({
  me,
  now: NOW,
  snapshotDir: join(tmp(), 'portable-copy'),
  isNetwork: () => Promise.resolve(false),
  takeOver: () => Promise.resolve(false),
  ...over,
});
/** A library folder with its `.nusic` folder, and nothing else yet. */
const libraryFolder = (): string => {
  const folder = join(tmp(), 'Music');
  mkdirSync(join(folder, PORTABLE_LIBRARY_DIR), { recursive: true });
  return folder;
};
const open = (file: string, exclusive = false) => {
  const r = openDatabase({
    file,
    migrationsDir,
    backupsDir: join(file, '..', 'backups'),
    appVersion: '0.0.1',
    exclusive,
  });
  if (!r.ok) throw new Error(r.error.code);
  return r.value.sqlite;
};

describe('lockState', () => {
  const lock = (o: Partial<Lock>): Lock => ({ host: 'other-pc', pid: 1, heartbeat: NOW, ...o });
  const dead = () => false;
  it('is free, mine, held, or stale after two minutes', () => {
    expect(lockState(null, me, NOW).kind).toBe('free');
    expect(lockState(lock({ ...me }), me, NOW).kind).toBe('mine');
    expect(lockState(lock({ heartbeat: NOW - 30_000 }), me, NOW).kind).toBe('held');
    expect(lockState(lock({ heartbeat: NOW - LOCK_STALE_MS + 1 }), me, NOW).kind).toBe('held');
    expect(lockState(lock({ heartbeat: NOW - LOCK_STALE_MS }), me, NOW).kind).toBe('stale');
  });
  it("is stale at once when this computer's process that held it is gone", () => {
    expect(lockState(lock({ host: me.host, pid: 99 }), me, NOW, dead).kind).toBe('stale');
    // Another computer's PIDs mean nothing here: only its heartbeat counts.
    expect(lockState(lock({ pid: 99 }), me, NOW, dead).kind).toBe('held');
  });
});

describe('preparePortable', () => {
  it('claims a free library with a lock holding host, PID and heartbeat', async () => {
    const folder = libraryFolder();
    const r = await preparePortable(folder, options());
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value).toMatchObject({
      folder,
      dbFile: join(folder, PORTABLE_LIBRARY_DIR, DB_NAME),
      coversDir: join(folder, PORTABLE_LIBRARY_DIR, 'covers'),
      readOnly: false,
      network: false,
    });
    expect(await readLock(r.value.dataDir)).toEqual({ ...me, heartbeat: NOW });
  });

  it('refuses a folder that is not there', async () => {
    const r = await preparePortable(join(tmp(), 'unplugged'), options());
    expect(r).toMatchObject({ ok: false, error: { code: 'PORTABLE_MISSING' } });
  });

  it("refuses a library another computer has open, naming it, and leaves that computer's lock", async () => {
    const folder = libraryFolder();
    const dataDir = join(folder, PORTABLE_LIBRARY_DIR);
    await writeLock(dataDir, { host: 'laptop', pid: 7 }, NOW - 60_000);
    let asked = false;
    const r = await preparePortable(
      folder,
      options({
        takeOver: () => {
          asked = true;
          return Promise.resolve(true);
        },
      }),
    );
    expect(r).toMatchObject({ ok: false, error: { code: 'PORTABLE_LOCKED', detail: 'laptop' } });
    expect(asked).toBe(false); // a live lock is never offered for takeover
    expect(await readLock(dataDir)).toEqual({ host: 'laptop', pid: 7, heartbeat: NOW - 60_000 });
  });

  it('takes over a stale lock only after the user agrees', async () => {
    const folder = libraryFolder();
    const dataDir = join(folder, PORTABLE_LIBRARY_DIR);
    const stale = { host: 'laptop', pid: 7, heartbeat: NOW - LOCK_STALE_MS - 1 };
    await writeLock(dataDir, stale, stale.heartbeat);
    const asked: Lock[] = [];
    const declined = await preparePortable(
      folder,
      options({
        takeOver: (lock) => {
          asked.push(lock);
          return Promise.resolve(false);
        },
      }),
    );
    expect(declined).toMatchObject({ ok: false, error: { code: 'PORTABLE_LOCKED' } });
    expect(asked).toEqual([stale]);
    expect(await readLock(dataDir)).toEqual(stale);

    const agreed = await preparePortable(
      folder,
      options({ takeOver: () => Promise.resolve(true) }),
    );
    expect(agreed.ok).toBe(true);
    expect(await readLock(dataDir)).toEqual({ ...me, heartbeat: NOW });
  });

  it('reads a damaged lock as stale from an unknown computer', async () => {
    const folder = libraryFolder();
    writeFileSync(join(folder, PORTABLE_LIBRARY_DIR, LOCK_NAME), '{"host":');
    const asked: Lock[] = [];
    await preparePortable(
      folder,
      options({
        takeOver: (lock) => {
          asked.push(lock);
          return Promise.resolve(true);
        },
      }),
    );
    expect(asked).toEqual([{ host: '', pid: 0, heartbeat: 0 }]);
  });

  // Windows ignores the read-only attribute on folders, and root writes anywhere.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'opens a read-only folder from a copy in the profile, writing nothing to it',
    async () => {
      const folder = libraryFolder();
      const dataDir = join(folder, PORTABLE_LIBRARY_DIR);
      const own = join(dataDir, DB_NAME);
      const sqlite = open(own);
      sqlite.prepare("INSERT INTO playlists (name, kind) VALUES ('Road trip', 'manual')").run();
      sqlite.close();
      const before = readFileSync(own);
      chmodSync(dataDir, 0o555);
      try {
        const snapshotDir = join(tmp(), 'portable-copy');
        const r = await preparePortable(folder, options({ snapshotDir }));
        if (!r.ok) throw new Error(r.error.code);
        expect(r.value).toMatchObject({
          readOnly: true,
          dbFile: join(snapshotDir, DB_NAME),
          backupsDir: join(snapshotDir, 'backups'),
        });
        expect(existsSync(join(dataDir, LOCK_NAME))).toBe(false);
        const copy = open(r.value.dbFile);
        expect(copy.prepare('SELECT name FROM playlists').pluck().all()).toEqual(['Road trip']);
        copy.close();
        expect(readFileSync(own).equals(before)).toBe(true);
      } finally {
        chmodSync(dataDir, 0o755);
      }
    },
  );

  // Windows ignores the read-only attribute on folders, and root writes anywhere.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'refuses a read-only folder with no library in it yet',
    async () => {
      const folder = libraryFolder();
      const dataDir = join(folder, PORTABLE_LIBRARY_DIR);
      chmodSync(dataDir, 0o555);
      try {
        const r = await preparePortable(folder, options());
        expect(r).toMatchObject({ ok: false, error: { code: 'PORTABLE_READ_ONLY_EMPTY' } });
      } finally {
        chmodSync(dataDir, 0o755);
      }
    },
  );

  it('turns a library made locally (WAL) into a rollback journal when it moves to a share', async () => {
    const folder = libraryFolder();
    const dbFile = join(folder, PORTABLE_LIBRARY_DIR, DB_NAME);
    const local = open(dbFile);
    expect(local.pragma('journal_mode', { simple: true })).toBe('wal');
    local.prepare("INSERT INTO playlists (name, kind) VALUES ('Kept', 'manual')").run();
    local.close();
    const r = await preparePortable(folder, options({ isNetwork: () => Promise.resolve(true) }));
    if (!r.ok) throw new Error(r.error.code);
    const shared = open(r.value.dbFile, true);
    expect(shared.pragma('journal_mode', { simple: true })).toBe('delete');
    expect(shared.prepare('SELECT name FROM playlists').pluck().all()).toEqual(['Kept']);
    shared.close();
    expect(existsSync(`${dbFile}-wal`)).toBe(false);
  });

  it('on a network share, opens with a rollback journal and exclusive locking', async () => {
    const folder = libraryFolder();
    const r = await preparePortable(folder, options({ isNetwork: () => Promise.resolve(true) }));
    if (!r.ok) throw new Error(r.error.code);
    expect(r.value.network).toBe(true);
    const sqlite = open(r.value.dbFile, r.value.network);
    expect(sqlite.pragma('journal_mode', { simple: true })).toBe('delete');
    expect(sqlite.pragma('locking_mode', { simple: true })).toBe('exclusive');
    sqlite.prepare("INSERT INTO playlists (name, kind) VALUES ('x', 'manual')").run();
    expect(existsSync(`${r.value.dbFile}-wal`)).toBe(false);
    sqlite.close();
  });
});

describe('a portable library on the move', () => {
  it('opens from another mount path and from a Windows-made path, with its stats intact', async () => {
    const first = libraryFolder();
    const dbFile = join(first, PORTABLE_LIBRARY_DIR, DB_NAME);
    mkdirSync(join(first, 'Artist', 'Album'), { recursive: true });
    writeFileSync(join(first, 'Artist', 'Album', '01 Song.mp3'), 'not really audio');

    // Made on Windows: the folder was E:\Music, and paths inside are relative with `/`.
    const made = open(dbFile);
    const rootId = Number(
      made
        .prepare("INSERT INTO library_roots (path, mode, added_at) VALUES (?, 'portable', 1)")
        .run('E:\\Music').lastInsertRowid,
    );
    const trackId = Number(
      made
        .prepare(
          `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key, play_count, skip_count, last_played_at,
             rating, loved)
           VALUES (?, 'Artist/Album/01 Song.mp3', 16, 1, 'Song', 'song', 7, 2, 1700000000000, 4, 1)`,
        )
        .run(rootId).lastInsertRowid,
    );
    made.close();

    const stats = (sqlite: ReturnType<typeof open>) =>
      sqlite
        .prepare(
          `SELECT id, play_count AS plays, skip_count AS skips, last_played_at AS last, rating,
             loved FROM tracks`,
        )
        .all();
    const expected = [
      { id: trackId, plays: 7, skips: 2, last: 1700000000000, rating: 4, loved: 1 },
    ];

    // Plugged into this computer at one mount point, then at another.
    let folder = first;
    for (const mount of ['run-media-usb', 'mnt-other']) {
      const moved = join(tmp(), mount);
      renameSync(folder, moved);
      folder = moved;
      const r = await preparePortable(folder, options());
      if (!r.ok) throw new Error(r.error.code);
      const sqlite = open(r.value.dbFile);
      expect(bindPortableRoot(sqlite, r.value.folder, NOW)).toBe(rootId);
      const target = new Roots(sqlite).resolveTrack(String(trackId));
      expect(target).toEqual({
        path: join(folder, 'Artist', 'Album', '01 Song.mp3'),
        root: folder,
      });
      expect(existsSync(target?.path ?? '')).toBe(true);
      expect(stats(sqlite)).toEqual(expected);
      expect(sqlite.prepare('SELECT count(*) FROM library_roots').pluck().get()).toBe(1);
      sqlite.close();
      releaseLock(r.value.dataDir, me);
    }
  });

  it('gives a new portable library its folder', () => {
    const folder = libraryFolder();
    const sqlite = open(join(folder, PORTABLE_LIBRARY_DIR, DB_NAME));
    const id = bindPortableRoot(sqlite, folder, NOW);
    expect(sqlite.prepare('SELECT path, mode FROM library_roots WHERE id = ?').get(id)).toEqual({
      path: folder,
      mode: 'portable',
    });
    sqlite.close();
  });

  it('refuses a library written by a newer version, leaving it as it was', async () => {
    const folder = libraryFolder();
    const dbFile = join(folder, PORTABLE_LIBRARY_DIR, DB_NAME);
    const newer = open(dbFile);
    newer
      .prepare("UPDATE meta SET value = ? WHERE key = 'schema_version'")
      .run(String(APP_SCHEMA_VERSION + 1));
    newer.close();
    const before = readFileSync(dbFile);

    const r = await preparePortable(folder, options());
    if (!r.ok) throw new Error(r.error.code);
    const opened = openDatabase({
      file: r.value.dbFile,
      migrationsDir,
      backupsDir: r.value.backupsDir,
      appVersion: '0.0.1',
    });
    expect(opened).toMatchObject({ ok: false, error: { code: 'DB_TOO_NEW' } });
    expect(readFileSync(dbFile).equals(before)).toBe(true);
    // Refused, the run lets go of the library at once (index.ts), so the newer app can open it.
    releaseLock(r.value.dataDir, me);
    expect(await readLock(r.value.dataDir)).toBeNull();
  });
});

describe('releaseLock and heartbeat', () => {
  it("removes only this run's lock", async () => {
    const dataDir = join(libraryFolder(), PORTABLE_LIBRARY_DIR);
    await writeLock(dataDir, { host: 'laptop', pid: 7 }, NOW);
    releaseLock(dataDir, me);
    expect(await readLock(dataDir)).not.toBeNull();
    await writeLock(dataDir, me, NOW);
    releaseLock(dataDir, me);
    expect(await readLock(dataDir)).toBeNull();
  });

  it('beats while the library is open, and says so once when another computer took it', async () => {
    const dataDir = join(libraryFolder(), PORTABLE_LIBRARY_DIR);
    await writeLock(dataDir, me, 1);
    let clock = 1;
    let lost = 0;
    const stop = heartbeat(
      dataDir,
      me,
      10,
      () => {
        lost++;
      },
      () => ++clock,
    );
    await waitFor(async () => ((await readLock(dataDir))?.heartbeat ?? 0) > 1);
    // The other computer keeps its lock fresh, as its own heartbeat would: a beat here that read
    // the lock just before the takeover can still write over it once.
    const laptop = { host: 'laptop', pid: 7 };
    await waitFor(async () => {
      if (lost === 0 && (await readLock(dataDir))?.host !== 'laptop')
        await writeLock(dataDir, laptop, NOW);
      return lost === 1;
    });
    await new Promise((r) => setTimeout(r, 50));
    expect(lost).toBe(1);
    expect(await readLock(dataDir)).toEqual({ host: 'laptop', pid: 7, heartbeat: NOW });
    stop();
  });
});

describe('portable library commands', () => {
  const setup = (
    picked: string | null,
    current: Parameters<typeof registerPortableCommands>[0]['current'] = null,
  ) => {
    const chosen: string[] = [];
    let restarts = 0;
    registerPortableCommands({
      current,
      pickFolder: () => Promise.resolve(picked),
      confirm: () => Promise.resolve(true),
      choose: (folder) => {
        chosen.push(folder);
        return Promise.resolve(ok({}));
      },
      restart: () => {
        restarts++;
      },
    });
    return { chosen, restarts: () => restarts };
  };

  it('creates a portable library in a folder of music and restarts into it', async () => {
    const folder = join(tmp(), 'Stick');
    mkdirSync(folder);
    const s = setup(folder);
    expect(await dispatch('library.createPortable', {}, 'menu')).toMatchObject({ ok: true });
    expect(existsSync(join(folder, PORTABLE_LIBRARY_DIR))).toBe(true);
    expect(s.chosen).toEqual([folder]);
    expect(s.restarts()).toBe(1);
  });

  it('refuses to create one where a library is already, and opens it instead', async () => {
    const folder = libraryFolder();
    open(join(folder, PORTABLE_LIBRARY_DIR, DB_NAME)).close();
    const s = setup(join(folder, PORTABLE_LIBRARY_DIR)); // the .nusic folder itself picked
    expect(await dispatch('library.createPortable', {}, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'PORTABLE_EXISTS' },
    });
    expect(await dispatch('library.openPortable', {}, 'menu')).toMatchObject({ ok: true });
    expect(s.chosen).toEqual([folder]);
  });

  it('refuses to open a folder with no library, and leaves the local library alone', async () => {
    const s = setup(tmp());
    expect(await dispatch('library.openPortable', {}, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'PORTABLE_NOT_LIBRARY' },
    });
    expect(await dispatch('library.useLocal', {}, 'menu')).toMatchObject({ ok: true });
    expect(s.chosen).toEqual([]);
    expect(s.restarts()).toBe(0);
  });
});

async function waitFor(check: () => Promise<boolean>, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}
