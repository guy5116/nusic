// Watch folders (phase-5 §5.4, ADR-340, ADR-341): new songs are offered, imported only when asked
// or by the folder's rule, copied (never moved), vetted before anything reads them, and tagged by
// the scanner (here in-process) from a copy in staging.
import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { id3v24, type Id3Tags } from '../../../scripts/lib/id3';
import type { EventPayload } from '../../shared/ipc/contract';
import { DEFAULT_ALBUM_TEMPLATE, DEFAULT_SINGLES_TEMPLATE } from '../../shared/naming';
import type { WatchFolder } from '../../shared/portability';
import { ok } from '../../shared/result';
import type { ScanJob } from '../../shared/scanner-protocol';
import { runJob } from '../../utility/scan-core';
import { dispatch } from '../commands/dispatcher';
import { jsonFile, type JsonFile } from '../player/session';
import type { ScannerChild } from './scan';
import {
  createWatchFolders,
  HandledSchema,
  type Handled,
  readTagsWith,
  trackInfoOf,
  type WatchFolders,
} from './watch-folders';

const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');

/** The MPEG frames of a generated fixture, without its tags. */
function mpegBody(): Buffer {
  const b = readFileSync(join(fixtures, 'audio', 'sine-cbr.mp3'));
  const start =
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0;
  const end = b.subarray(-128, -125).toString('latin1') === 'TAG' ? b.length - 128 : b.length;
  return b.subarray(start, end);
}
const body = mpegBody();
const mp3 = (tags: Id3Tags): Buffer => Buffer.concat([id3v24(tags), body]);

/** The scanner utility, run in this process. */
const inProcess = (): ScannerChild => {
  const ee = new EventEmitter();
  let dead = false;
  return {
    postMessage: (job: ScanJob) => {
      void runJob(structuredClone(job), (m) => {
        if (!dead) setImmediate(() => ee.emit('message', structuredClone(m)));
      });
    },
    on: (event: string, listener: (arg: never) => void) =>
      ee.on(event, listener as (a: unknown) => void),
    kill: () => {
      if (!dead) setImmediate(() => ee.emit('exit', 0));
      dead = true;
      return true;
    },
  };
};

async function waitFor(check: () => boolean, ms = 20_000): Promise<void> {
  const end = Date.now() + ms;
  while (!check()) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((r) => setTimeout(r, 10));
  }
}

/** Every file under `dir`, as `/`-separated paths relative to it. */
const filesIn = (dir: string): string[] =>
  existsSync(dir)
    ? readdirSync(dir, { recursive: true, withFileTypes: true })
        .filter((e) => e.isFile())
        .map((e) =>
          join(e.parentPath, e.name)
            .slice(dir.length + 1)
            .split('\\')
            .join('/'),
        )
        .sort()
    : [];

describe('watch folders', () => {
  let base: string;
  let downloads: string;
  let library: string;
  let staging: string;
  let folders: WatchFolder[];
  let picked: string | null;
  let managed: boolean;
  let indexed: string[];
  let indexFails: boolean;
  let notices: EventPayload<'app.notice'>[];
  let watchers: Map<string, (path: string) => void>;
  let watch: WatchFolders;
  let handled: JsonFile<Handled>;

  const make = (): WatchFolders =>
    createWatchFolders({
      folders: () => folders,
      saveFolders: (list) => {
        folders = list;
        return Promise.resolve(ok({}));
      },
      handled: (handled = jsonFile(join(base, 'handled.json'), HandledSchema)),
      pickFolder: () => Promise.resolve(picked),
      libraryRoots: () => [library],
      managedRoot: () => (managed ? { id: 1, path: library } : undefined),
      staging,
      readTags: readTagsWith(inProcess),
      index: (_rootId, rel) => {
        indexed.push(rel);
        return Promise.resolve(indexFails ? null : indexed.length);
      },
      templates: () => ({ album: DEFAULT_ALBUM_TEMPLATE, singles: DEFAULT_SINGLES_TEMPLATE }),
      floorBytes: () => 0,
      notify: (n) => {
        notices.push(n);
      },
      changed: () => undefined,
      watch: (dir, onFile) => {
        watchers.set(dir, onFile);
        return () => {
          watchers.delete(dir);
        };
      },
    });
  /** A file lands in Downloads and the watcher says so. */
  const land = (name: string, bytes: Buffer | string): string => {
    const path = join(downloads, name);
    writeFileSync(path, bytes);
    watchers.get(downloads)?.(path);
    return path;
  };
  const offers = () => watch.state().offers;
  const folderId = () => folders[0]?.id ?? '';

  afterEach(() => {
    watch.stop();
  });

  beforeEach(async () => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-watch-')));
    downloads = join(base, 'Downloads');
    library = join(base, 'Library');
    staging = join(base, 'staging');
    mkdirSync(downloads);
    mkdirSync(library);
    folders = [];
    picked = downloads;
    managed = true;
    indexed = [];
    indexFails = false;
    notices = [];
    watchers = new Map();
    watch = make();
    await watch.start();
    // A song already there when the folder is added is not offered.
    const old = join(downloads, 'old.mp3');
    writeFileSync(old, mp3({ title: 'Old' }));
    utimesSync(old, new Date(2020, 0, 1), new Date(2020, 0, 1));
    await new Promise((r) => setTimeout(r, 20)); // its ctime too is before the folder was added
    expect(await dispatch('watch.addFolder', {}, 'menu')).toMatchObject({ ok: true });
    await waitFor(() => watch.state().folders.length === 1);
    await new Promise((r) => setTimeout(r, 20)); // the first sweep
  });

  it('offers a new song and imports nothing until asked', async () => {
    expect(offers()).toEqual([]);
    land('song.mp3', mp3({ title: 'Wave', artist: 'Tide', album: 'Shore', track: '3' }));
    await waitFor(() => offers().length === 1);
    expect(offers()[0]).toMatchObject({ name: 'song.mp3', importing: false, folderId: folderId() });
    await new Promise((r) => setTimeout(r, 50));
    expect(indexed).toEqual([]);
    expect(filesIn(library)).toEqual([]);
  });

  it('imports by copying into the library, filed by the naming template; the original stays', async () => {
    const bytes = mp3({ title: 'Wave', artist: 'Tide', album: 'Shore', track: '3' });
    const original = land('song.mp3', bytes);
    await waitFor(() => offers().length === 1);
    await dispatch('watch.import', { ids: [offers()[0]?.id ?? ''] }, 'menu');
    await watch.idle();
    expect(indexed).toEqual(['Tide/Shore/03 - Wave.mp3']);
    expect(filesIn(library)).toEqual(['Tide/Shore/03 - Wave.mp3']);
    expect(readFileSync(join(library, 'Tide', 'Shore', '03 - Wave.mp3')).equals(bytes)).toBe(true);
    expect(readFileSync(original).equals(bytes)).toBe(true); // never moved or changed
    expect(offers()).toEqual([]);
    expect(filesIn(staging)).toEqual([]);
    expect(notices).toContainEqual(
      expect.objectContaining({ messageKey: 'notice.watch.imported', params: { count: 1 } }),
    );
    // Imported once, it is not offered again; and a fresh watcher remembers that.
    watchers.get(downloads)?.(original);
    watch.stop();
    await handled.flushed();
    watch = make();
    await watch.start();
    await new Promise((r) => setTimeout(r, 50));
    expect(offers()).toEqual([]);
  });

  it('forgets a dismissed song, unless the file changes', async () => {
    const path = land('mix.mp3', mp3({ title: 'Mix' }));
    await waitFor(() => offers().length === 1);
    await dispatch('watch.dismiss', {}, 'menu');
    expect(offers()).toEqual([]);
    watchers.get(downloads)?.(path);
    await new Promise((r) => setTimeout(r, 50));
    expect(offers()).toEqual([]);
    land('mix.mp3', mp3({ title: 'Mix (longer)' }));
    await waitFor(() => offers().length === 1);
    expect(indexed).toEqual([]);
  });

  it("imports at once by the folder's rule, and turning it on imports what waits", async () => {
    land('first.mp3', mp3({ title: 'First', artist: 'A' }));
    await waitFor(() => offers().length === 1);
    await dispatch('watch.setAuto', { id: folderId(), auto: true }, 'menu');
    await waitFor(() => indexed.length === 1);
    land('second.mp3', mp3({ title: 'Second', artist: 'A' }));
    await waitFor(() => indexed.length === 2);
    await watch.idle();
    expect(indexed).toEqual(['A/Singles/First.mp3', 'A/Singles/Second.mp3']);
    expect(folders[0]?.auto).toBe(true);
  });

  it('refuses a file whose first bytes are not audio, before anything reads it', async () => {
    land('playlist.mp3', readFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3')));
    await waitFor(() => offers().length === 1);
    await dispatch('watch.import', {}, 'menu');
    await watch.idle();
    expect(indexed).toEqual([]);
    expect(filesIn(library)).toEqual([]);
    expect(filesIn(staging)).toEqual([]);
    expect(notices).toContainEqual(
      expect.objectContaining({
        messageKey: 'error.watch.notAudio',
        params: { name: 'playlist.mp3' },
      }),
    );
  });

  it('refuses a link that leads out of the watch folder', async () => {
    const outside = join(base, 'secret.mp3');
    writeFileSync(outside, mp3({ title: 'Secret' }));
    const link = join(downloads, 'link.mp3');
    symlinkSync(outside, link);
    watchers.get(downloads)?.(link);
    await waitFor(() => offers().length === 1);
    await dispatch('watch.import', {}, 'menu');
    await watch.idle();
    expect(indexed).toEqual([]);
    expect(filesIn(library)).toEqual([]);
    expect(notices).toContainEqual(
      expect.objectContaining({ messageKey: 'error.download.securityPath' }),
    );
  });

  it('keeps the offers when there is no managed folder to file them in', async () => {
    managed = false;
    land('a.mp3', mp3({ title: 'A' }));
    land('b.mp3', mp3({ title: 'B' }));
    await waitFor(() => offers().length === 2);
    await dispatch('watch.import', {}, 'menu');
    await watch.idle();
    expect(offers().map((o) => o.importing)).toEqual([false, false]);
    expect(notices.filter((n) => n.messageKey === 'error.download.noManagedFolder')).toHaveLength(
      1,
    );
  });

  it('offers a copy that kept its old modified time', async () => {
    const path = join(downloads, 'copied.mp3');
    writeFileSync(path, mp3({ title: 'Copied' }));
    utimesSync(path, new Date(2019, 0, 1), new Date(2019, 0, 1)); // as cp -p and unzip leave it
    watchers.get(downloads)?.(path);
    await waitFor(() => offers().length === 1);
  });

  it('keeps offering a song whose import failed for a passing reason', async () => {
    indexFails = true;
    const path = land('busy.mp3', mp3({ title: 'Busy' }));
    await waitFor(() => offers().length === 1);
    await dispatch('watch.import', {}, 'menu');
    await watch.idle();
    expect(offers()).toMatchObject([{ name: 'busy.mp3', importing: false }]);
    expect(notices).toContainEqual(
      expect.objectContaining({ messageKey: 'error.download.index', params: { name: 'busy.mp3' } }),
    );
    // Asked again, it imports.
    indexFails = false;
    await dispatch('watch.import', {}, 'menu');
    await watch.idle();
    expect(offers()).toEqual([]);
    expect(existsSync(path)).toBe(true);
  });

  it('refuses a library folder, one inside it or around it, and the same folder twice', async () => {
    for (const p of [library, join(library, 'sub'), base, downloads]) {
      mkdirSync(p, { recursive: true });
      picked = p;
      const r = await dispatch('watch.addFolder', {}, 'menu');
      expect(r).toMatchObject({ ok: false });
    }
    expect(folders).toHaveLength(1);
  });

  it('stops watching a removed folder and drops its offers', async () => {
    land('x.mp3', mp3({ title: 'X' }));
    await waitFor(() => offers().length === 1);
    await dispatch('watch.removeFolder', { id: folderId() }, 'menu');
    expect(folders).toEqual([]);
    expect(watchers.size).toBe(0);
    expect(offers()).toEqual([]);
    expect(existsSync(join(downloads, 'x.mp3'))).toBe(true);
  });
});

describe('trackInfoOf', () => {
  it('splits credits and falls back to the file name for a title', () => {
    const info = trackInfoOf(
      {
        title: null,
        artist: 'Tide feat. Moon',
        artists: [],
        album: null,
        albumArtist: null,
        trackNo: null,
        trackTotal: null,
        discNo: null,
        discTotal: null,
        year: null,
        genres: [],
      } as unknown as Parameters<typeof trackInfoOf>[0],
      'Downloaded',
    );
    expect(info.title).toBe('Downloaded');
    expect(info.artists).toEqual(['Tide', 'Moon']);
  });
});
