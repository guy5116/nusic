// Device sync (phase-5 §5.4, ADR-346, ADR-347): incremental, relative M3U8s, ffmpeg with
// locked-down arguments, ID3v2.3 on request, and nothing ever written outside the chosen folder.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { SYNC_STATE_FILE } from '../../shared/constants';
import {
  DEFAULT_ALBUM_TEMPLATE,
  DEFAULT_SINGLES_TEMPLATE,
  type TrackInfo,
} from '../../shared/naming';
import { err, ok } from '../../shared/result';
import { syncArgs, syncToFolder, wayFor, type SyncOptions, type SyncPlaylist } from './device';
import type { LibraryTrack } from './tracks';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');
const hostile = join(import.meta.dirname, '../../../tests/fixtures/generated/hostile');
const ffmpegDir = testFfmpegDir();
const ffmpeg = ffmpegDir && join(ffmpegDir, process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

const templates = { album: DEFAULT_ALBUM_TEMPLATE, singles: DEFAULT_SINGLES_TEMPLATE };
const original: SyncOptions = { format: 'original', id3v23: false, templates };

/** Every file and link under `dir`, `/`-separated and relative to it. */
const filesIn = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => !e.isDirectory())
    .map((e) =>
      join(e.parentPath, e.name)
        .slice(dir.length + 1)
        .split('\\')
        .join('/'),
    )
    .sort();

describe('syncToFolder', () => {
  let base: string;
  let library: string;
  let dest: string;
  let nextId: number;

  const info = (o: Partial<TrackInfo>): TrackInfo => ({
    title: 'Wave',
    artists: ['Tide'],
    album: 'Shore',
    albumArtists: [],
    track: 3,
    trackTotal: null,
    disc: null,
    discTotal: null,
    year: null,
    genres: [],
    ...o,
  });
  /** A song in the library, made from a generated fixture. */
  const song = (fixture: string, o: Partial<TrackInfo> = {}, bitrate: number | null = null) => {
    const id = nextId++;
    const path = join(library, `${String(id)}-${fixture}`);
    copyFileSync(join(fixture === 'playlist-as-audio.mp3' ? hostile : audio, fixture), path);
    const st = statSync(path);
    return {
      id,
      path,
      root: library,
      size: st.size,
      mtimeMs: st.mtimeMs,
      bitrate,
      durationMs: 2000,
      isrc: null,
      info: info(o),
    } satisfies LibraryTrack;
  };
  const sync = (
    playlists: SyncPlaylist[],
    o: SyncOptions = original,
    signal = new AbortController().signal,
  ) =>
    syncToFolder(dest, playlists, o, {
      userData: base,
      ffmpeg: () =>
        Promise.resolve(ffmpeg ? ok(ffmpeg) : err('TOOL_MISSING', 'error.tool.missing')),
      signal,
      progress: () => undefined,
    });

  beforeEach(() => {
    base = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-sync-')));
    library = join(base, 'Library');
    dest = join(base, 'Stick');
    mkdirSync(library);
    mkdirSync(dest);
    nextId = 1;
  });

  it('copies the playlists with an M3U8 each, its paths relative to the folder', async () => {
    const a = song('sine-cbr.mp3');
    const b = song('sine.flac', { title: 'Calm', artists: ['Moon'], album: null, track: null });
    const r = await sync([
      { name: 'Road Trip', tracks: [a, b] },
      { name: 'Calm', tracks: [b] },
    ]);
    expect(r).toEqual(ok({ written: 2, unchanged: 0, failed: 0, playlists: 2 }));
    expect(filesIn(dest)).toEqual([
      SYNC_STATE_FILE,
      'Calm.m3u8',
      'Moon/Singles/Calm.flac',
      'Road Trip.m3u8',
      'Tide/Shore/03 - Wave.mp3',
    ]);
    expect(readFileSync(join(dest, 'Tide/Shore/03 - Wave.mp3')).equals(readFileSync(a.path))).toBe(
      true,
    );
    expect(readFileSync(join(dest, 'Road Trip.m3u8'), 'utf8')).toBe(
      [
        '#EXTM3U',
        '#PLAYLIST:Road Trip',
        '#EXTINF:2,Tide - Wave',
        'Tide/Shore/03 - Wave.mp3',
        '#EXTINF:2,Moon - Calm',
        'Moon/Singles/Calm.flac',
        '',
      ].join('\n'),
    );
  });

  it('writes only what is new or changed the next time', async () => {
    const a = song('sine-cbr.mp3');
    const b = song('sine.flac', { title: 'Calm' });
    const list = (): SyncPlaylist[] => [{ name: 'Mix', tracks: [a, b] }];
    await sync(list());
    expect(await sync(list())).toEqual(ok({ written: 0, unchanged: 2, failed: 0, playlists: 1 }));
    // The source changed (tags edited): written again. Deleted on the device: written again.
    utimesSync(a.path, new Date(2030, 0, 1), new Date(2030, 0, 1));
    a.mtimeMs = statSync(a.path).mtimeMs;
    rmSync(join(dest, 'Tide/Shore/03 - Calm.flac'));
    expect(await sync(list())).toEqual(ok({ written: 2, unchanged: 0, failed: 0, playlists: 1 }));
    // The same song under another format is another file.
    if (ffmpeg) {
      const r = await sync(list(), { ...original, format: 'mp3-128' });
      expect(r).toMatchObject({ ok: true, value: { written: 2, failed: 0 } });
    }
  });

  it('keeps hostile names inside the folder', async () => {
    const tracks = [
      song('sine-cbr.mp3', { title: '../../../escape', artists: ['..'], album: '..' }),
      song('sine-cbr.mp3', { title: 'a/b\\c', artists: ['/etc'], album: 'C:\\Windows' }),
      song('sine-cbr.mp3', { title: 'CON', artists: ['nul'], album: '. ' }),
      song('sine-cbr.mp3', { title: '\u202Egnp.exe', artists: ['x\u0000y'], album: '\n' }),
    ];
    const r = await sync([
      { name: '../../evil', tracks },
      { name: '/etc/passwd', tracks },
      { name: '..', tracks },
    ]);
    expect(r).toMatchObject({ ok: true, value: { written: 4, failed: 0, playlists: 3 } });
    // Nothing beside the folder: the library and the device folder are all there is.
    expect(readdirSync(base).sort()).toEqual(['Library', 'Stick']);
    expect(filesIn(dest)).toHaveLength(4 + 3 + 1);
    for (const f of filesIn(dest)) {
      const real = realpathSync.native(join(dest, f));
      expect(real.startsWith(`${dest}/`) || real.startsWith(`${dest}\\`)).toBe(true);
    }
    for (const m of filesIn(dest).filter((f) => f.endsWith('.m3u8'))) {
      const paths = readFileSync(join(dest, m), 'utf8')
        .split('\n')
        .filter((l) => l !== '' && !l.startsWith('#'));
      expect(paths).toHaveLength(4);
      for (const p of paths) expect(existsSync(join(dest, p))).toBe(true);
    }
  });

  it.skipIf(process.platform === 'win32')(
    'never follows a link planted on the device out of the folder',
    async () => {
      const outside = join(base, 'Outside');
      mkdirSync(outside);
      symlinkSync(outside, join(dest, 'Tide'));
      const r = await sync([{ name: 'Mix', tracks: [song('sine-cbr.mp3')] }]);
      expect(r).toMatchObject({ ok: true, value: { written: 0, failed: 1 } });
      expect(readdirSync(outside)).toEqual([]);
    },
  );

  it("never replaces a file or playlist it didn't write", async () => {
    mkdirSync(join(dest, 'Tide', 'Shore'), { recursive: true });
    writeFileSync(join(dest, 'Tide', 'Shore', '03 - Wave.mp3'), 'mine');
    writeFileSync(join(dest, 'Mix.m3u8'), 'mine too');
    const a = song('sine-cbr.mp3');
    await sync([{ name: 'Mix', tracks: [a] }]);
    expect(readFileSync(join(dest, 'Tide', 'Shore', '03 - Wave.mp3'), 'utf8')).toBe('mine');
    expect(readFileSync(join(dest, 'Mix.m3u8'), 'utf8')).toBe('mine too');
    expect(existsSync(join(dest, 'Tide', 'Shore', '03 - Wave (2).mp3'))).toBe(true);
    expect(readFileSync(join(dest, 'Mix (2).m3u8'), 'utf8')).toContain('03 - Wave (2).mp3');
    // Its own files it updates in place.
    expect(await sync([{ name: 'Mix', tracks: [a] }])).toMatchObject({
      value: { written: 0, unchanged: 1 },
    });
  });

  it('reuses a folder on the device whose name differs only in case', async () => {
    mkdirSync(join(dest, 'TIDE'));
    await sync([{ name: 'Mix', tracks: [song('sine-cbr.mp3')] }]);
    expect(filesIn(dest)).toContain('TIDE/Shore/03 - Wave.mp3');
    expect(readFileSync(join(dest, 'Mix.m3u8'), 'utf8')).toContain('\nTIDE/Shore/03 - Wave.mp3\n');
  });

  it('refuses a source whose first bytes are not audio', async () => {
    const r = await sync([{ name: 'Mix', tracks: [song('playlist-as-audio.mp3')] }]);
    expect(r).toMatchObject({ ok: true, value: { written: 0, failed: 1 } });
    expect(filesIn(dest)).toEqual([SYNC_STATE_FILE, 'Mix.m3u8']);
  });

  it('stops when asked, keeping what was written', async () => {
    const stop = new AbortController();
    stop.abort();
    const r = await sync([{ name: 'Mix', tracks: [song('sine-cbr.mp3')] }], original, stop.signal);
    expect(r).toEqual(ok({ written: 0, unchanged: 0, failed: 0, playlists: 0 }));
  });

  it.skipIf(!ffmpeg)('converts to MP3 with ID3v2.3 tags when asked', async () => {
    const flac = song('sine.flac');
    const mp3 = song('sine-cbr.mp3', { title: 'Copied' }, 128_000);
    const r = await sync([{ name: 'Car', tracks: [flac, mp3] }], {
      format: 'mp3-192',
      id3v23: true,
      templates,
    });
    expect(r).toMatchObject({ ok: true, value: { written: 2, failed: 0 } });
    const converted = readFileSync(join(dest, 'Tide/Shore/03 - Wave.mp3'));
    expect(converted.subarray(0, 4)).toEqual(Buffer.from([0x49, 0x44, 0x33, 3])); // "ID3", v2.3
    // An MP3 already at or below the bitrate is remuxed for its tags, not encoded again.
    const remuxed = readFileSync(join(dest, 'Tide/Shore/03 - Copied.mp3'));
    expect(remuxed.subarray(0, 4)).toEqual(Buffer.from([0x49, 0x44, 0x33, 3]));
    expect(filesIn(dest).some((f) => f.includes('.nusic-tmp-'))).toBe(false);
  });
});

describe('wayFor and syncArgs', () => {
  const o = (format: SyncOptions['format'], id3v23 = false): SyncOptions => ({
    format,
    id3v23,
    templates,
  });
  it('copies what it can, remuxes MP3 for ID3v2.3, and encodes the rest', () => {
    const mp3At = (bitrate: number | null) => ({ path: '/m/a.mp3', bitrate });
    expect(wayFor(mp3At(320_000), o('original'))).toEqual({ kind: 'copy' });
    expect(wayFor(mp3At(320_000), o('original', true))).toEqual({ kind: 'remux' });
    expect(wayFor({ path: '/m/a.flac', bitrate: null }, o('original', true))).toEqual({
      kind: 'copy',
    });
    expect(wayFor(mp3At(128_000), o('mp3-192'))).toEqual({ kind: 'copy' });
    expect(wayFor(mp3At(128_000), o('mp3-192', true))).toEqual({ kind: 'remux' });
    expect(wayFor(mp3At(320_000), o('mp3-192'))).toEqual({ kind: 'mp3', kbps: 192 });
    expect(wayFor(mp3At(null), o('mp3-128'))).toEqual({ kind: 'mp3', kbps: 128 });
    expect(wayFor({ path: '/m/a.FLAC', bitrate: 900_000 }, o('mp3-320'))).toEqual({
      kind: 'mp3',
      kbps: 320,
    });
  });

  it('gives ffmpeg the threat-5 flags, the demuxer before the input, and one audio stream', () => {
    const args = syncArgs('flac', '/m/-i.flac', '/d/out.mp3', { kind: 'mp3', kbps: 192 }, true);
    expect(args.slice(0, 7)).toEqual([
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-loglevel',
      'error',
      '-protocol_whitelist',
      'file,pipe',
    ]);
    expect(args.slice(args.indexOf('-f'), args.indexOf('-i') + 2)).toEqual([
      '-f',
      'flac',
      '-i',
      '/m/-i.flac',
    ]);
    expect(args).toEqual(expect.arrayContaining(['-map', '0:a:0', '-map', '0:v:0?']));
    expect(args.join(' ')).toContain('-c:a libmp3lame -b:a 192k -id3v2_version 3 -f mp3 -y');
    expect(args.at(-1)).toBe('/d/out.mp3');
    const bare = syncArgs('mp3', '/m/a.mp3', '/d/a.mp3', { kind: 'remux' }, false, false);
    expect(bare).not.toContain('0:v:0?');
    expect(bare.join(' ')).toContain('-c:a copy -id3v2_version 4');
  });
});
