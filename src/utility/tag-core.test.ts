// The tag round trip (phase-2 exit criterion, ADR-009) on the tagger's taglib-wasm writer, run
// in-process: every written value and the cover read back through music-metadata, artists and
// genres as separate values, fields Nusic doesn't write survive (planted by ffmpeg and byte
// splices, never by TagLib), and the audio packets and decoded samples are unchanged. Also the
// atomic write's refusals: a symlink escape, a read-only file, a file that isn't audio.
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  chmodSync,
  copyFileSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  statSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import { FileOperationError, TagLib } from 'taglib-wasm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ffmpegSync, testFfmpegDir } from '../../tests/fixtures/fake-tools/install';
import { forkedTagger } from '../../tests/fixtures/tagger';
import { readChapters } from '../main/analysis/chapters';
import type { TagError, TagJob, TagReply } from '../main/tags/taglib-tag-writer';
import { patchOf, type TagPatch, type Tags } from '../main/tags/tag-writer';
import { taggerPort, writeTags } from './tag-core';

const fixtures = join(import.meta.dirname, '../../tests/fixtures/generated');
const JPEG = readFileSync(join(fixtures, 'audio', 'cover.jpg'));

const TAGS: Tags = {
  title: 'Hostile <script>"/../x" = ; # \\ ✓ Ünïcode',
  artists: ['Alpha', 'Beta'],
  album: 'The Album',
  albumArtists: ['Alpha', 'Gamma'],
  track: { no: 3, total: 12 },
  disc: { no: 1, total: 2 },
  year: 2021,
  genres: ['Rock', 'Pop'],
  cover: { data: JPEG, mime: 'image/jpeg' },
  custom: { NUSIC_SOURCE: 'https://example.com/watch?v=1&x=#;' },
};

const FORMATS = [
  { ext: 'mp3', fixture: 'sine-vbr-xing.mp3', vorbis: false },
  { ext: 'm4a', fixture: 'sine.m4a', vorbis: false },
  { ext: 'flac', fixture: 'sine.flac', vorbis: true },
  { ext: 'ogg', fixture: 'sine.ogg', vorbis: true },
  { ext: 'opus', fixture: 'sine.opus', vorbis: true },
] as const;

const md5 = (file: string, decode: boolean): string =>
  ffmpegSync([
    '-v',
    'error',
    '-i',
    file,
    '-map',
    '0:a',
    ...(decode ? [] : ['-c', 'copy']),
    '-f',
    'md5',
    '-',
  ]).trim();

const tmpFiles = (dir: string): string[] =>
  readdirSync(dir).filter((f) => f.startsWith('.nusic-tmp-'));

type JobOptions = Partial<Pick<TagJob, 'id3v2Version' | 'preserve' | 'id3v1'>>;

function setup(): {
  dir: string;
  /** A download's write: null when the file was replaced, else the error. */
  write: (file: string, tags?: Tags, v?: 3 | 4) => Promise<TagError | null>;
  /** Any patch, with the whole reply. */
  patch: (file: string, p: TagPatch, o?: JobOptions) => Promise<TagReply>;
} {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-tags-'));
  let id = 0;
  const patch = (file: string, p: TagPatch, o: JobOptions = {}): Promise<TagReply> => {
    const job: TagJob = {
      id: id++,
      path: file,
      within: dir,
      patch: p,
      id3v2Version: 4,
      preserve: false,
      id3v1: null,
      ...o,
    };
    return writeTags(structuredClone(job));
  };
  const write = async (file: string, tags = TAGS, v: 3 | 4 = 4): Promise<TagError | null> => {
    const r = await patch(file, patchOf(tags), { id3v2Version: v });
    return r.ok ? null : r.error;
  };
  return { dir, write, patch };
}

/** ID3v2.4 sizes are syncsafe: 7 bits a byte. */
const syncsafe = (n: number): Buffer =>
  Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);

/** Adds `XNUS`, a frame no tool knows (ffmpeg drops it), to the ID3v2.4 tag ffmpeg wrote. */
function spliceId3Frame(file: string): void {
  const b = readFileSync(file);
  expect([b.toString('latin1', 0, 3), b.readUInt8(3), b.readUInt8(5)]).toEqual(['ID3', 4, 0]);
  const body = Buffer.from('nusic-unknown-frame');
  const frame = Buffer.concat([Buffer.from('XNUS'), syncsafe(body.length), Buffer.alloc(2), body]);
  const size =
    (b.readUInt8(6) << 21) | (b.readUInt8(7) << 14) | (b.readUInt8(8) << 7) | b.readUInt8(9);
  const header = Buffer.from(b.subarray(0, 10));
  syncsafe(size + frame.length).copy(header, 6);
  writeFileSync(file, Buffer.concat([header, frame, b.subarray(10)]));
}

/** Adds an APPLICATION block (id `NUSI`) right after STREAMINFO, which is never the last. */
function spliceFlacApplication(file: string): void {
  const b = readFileSync(file);
  expect([b.toString('latin1', 0, 4), b.readUInt8(4)]).toEqual(['fLaC', 0]);
  const data = Buffer.from('NUSInusic-app-block');
  const block = Buffer.concat([Buffer.from([2, 0, 0, data.length]), data]);
  const at = 4 + 4 + 34; // the marker, STREAMINFO's header and its 34 bytes
  writeFileSync(file, Buffer.concat([b.subarray(0, at), block, b.subarray(at)]));
}

/** A copy of the fixture with fields Nusic never writes, as another tagger would leave them. */
function planted(dir: string, fixture: string, ext: string): string {
  const out = join(dir, `in.${ext}`);
  ffmpegSync([
    '-v',
    'error',
    '-i',
    join(fixtures, 'audio', fixture),
    '-map',
    '0',
    '-c',
    'copy',
    '-metadata',
    'KEEP_ME=kept',
    '-metadata:s:a:0',
    'KEEP_ME=kept',
    // A key shaped like an ffmetadata section header.
    '-metadata',
    '[STREAM]ODD=odd',
    '-metadata:s:a:0',
    '[STREAM]ODD=odd',
    ...(ext === 'mp3' ? ['-metadata', 'id3v2_priv.nusic.test=private'] : []),
    out,
  ]);
  if (ext === 'mp3') spliceId3Frame(out);
  if (ext === 'flac') spliceFlacApplication(out);
  return out;
}

const native = (m: IAudioMetadata, id: string): unknown[] =>
  Object.values(m.native)
    .flat()
    .filter((t) => t.id === id)
    .map((t) => t.value);

afterEach(() => {
  vi.restoreAllMocks();
});

describe.skipIf(!testFfmpegDir())('tagger (taglib-wasm)', () => {
  describe.each(FORMATS)('$ext', ({ ext, fixture, vorbis }) => {
    it('writes every value and the cover, keeps other fields, and leaves the audio as it was', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const packets = md5(file, false);
      expect(await write(file)).toBeNull();

      const m = await parseFile(file);
      const c = m.common;
      expect(c.title).toBe(TAGS.title);
      expect(c.album).toBe('The Album');
      expect([c.trackNumber, c.trackTotal, c.discNumber, c.discTotal]).toEqual([3, 12, 1, 2]);
      expect(c.year).toBe(2021);
      const [cover, ...more] = c.picture ?? [];
      expect(more).toEqual([]);
      expect(Buffer.from(cover?.data ?? []).equals(JPEG)).toBe(true);
      expect(cover?.format).toBe('image/jpeg');
      const source = { m4a: '----:com.apple.iTunes:NUSIC_SOURCE', mp3: 'TXXX:NUSIC_SOURCE' };
      expect(native(m, vorbis ? 'NUSIC_SOURCE' : source[ext])).toEqual([TAGS.custom.NUSIC_SOURCE]);
      if (ext !== 'm4a') {
        expect(native(m, vorbis ? 'KEEP_ME' : 'TXXX:KEEP_ME')).toEqual(['kept']);
        expect(native(m, vorbis ? '[STREAM]ODD' : 'TXXX:[STREAM]ODD')).toEqual(['odd']);
      } else {
        // ffmpeg's MP4 muxer keeps no custom keys; its own encoder atom is the one it planted.
        expect(native(m, '©too')).toEqual([expect.stringMatching(/^Lavf/u)]);
      }
      expect(md5(file, false)).toBe(packets);
      expect(tmpFiles(dir)).toEqual([]);
    });

    it('decodes to the same samples', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const pcm = md5(file, true);
      expect(await write(file)).toBeNull();
      expect(md5(file, true)).toBe(pcm);
    });

    it('stores each artist and genre as its own value', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      expect(await write(file)).toBeNull();
      const c = (await parseFile(file)).common;
      expect([c.artists, c.albumArtists, c.genres]).toEqual([
        TAGS.artists,
        TAGS.albumArtists,
        TAGS.genres,
      ]);
    });

    it('drops the old values of the fields it owns, and keeps the pictures when given none', async () => {
      const { dir, write } = setup();
      const file = planted(dir, fixture, ext);
      const before = (await parseFile(file)).common.picture;
      const bare: Tags = {
        ...TAGS,
        album: null,
        albumArtists: [],
        track: { no: 3, total: null },
        disc: null,
        year: null,
        genres: [],
        cover: null,
        custom: {},
      };
      expect(await write(file, bare)).toBeNull();
      const c = (await parseFile(file)).common;
      expect([c.album, c.albumArtist, c.trackTotal, c.discNumber, c.year, c.genres]).toEqual([
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
        undefined,
      ]);
      expect(c.trackNumber).toBe(3);
      expect(c.picture?.map((p) => p.data.byteLength)).toEqual(
        before?.map((p) => p.data.byteLength),
      );
    });
  });

  it('M4A keeps NUSIC_SOURCE and a freeform atom it did not write', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine.m4a', 'm4a');
    // Another tool's freeform atom (TagLib writes it here: ffmpeg's MP4 muxer can't).
    expect(await write(file, { ...TAGS, custom: { OTHER_TOOL: 'kept' } })).toBeNull();
    expect(await write(file)).toBeNull();
    const m = await parseFile(file);
    expect(native(m, '----:com.apple.iTunes:OTHER_TOOL')).toEqual(['kept']);
    expect(native(m, '----:com.apple.iTunes:NUSIC_SOURCE')).toEqual([TAGS.custom.NUSIC_SOURCE]);
  });

  it('an unknown ID3 frame and a FLAC APPLICATION block survive', async () => {
    const { dir, write } = setup();
    const mp3 = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const flac = planted(dir, 'sine.flac', 'flac');
    expect(await write(mp3)).toBeNull();
    expect(await write(flac)).toBeNull();
    // music-metadata skips frames and blocks it doesn't know, so the bytes are searched.
    expect(readFileSync(mp3).includes('XNUS')).toBe(true);
    expect(readFileSync(mp3).includes('nusic-unknown-frame')).toBe(true);
    expect(native(await parseFile(mp3), 'PRIV')).toHaveLength(1);
    expect(readFileSync(flac).includes('NUSInusic-app-block')).toBe(true);
  });

  it('writes ID3v2.3 with TYER when asked, still one value per artist', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    expect(await write(file, TAGS, 3)).toBeNull();
    const m = await parseFile(file);
    expect(m.format.tagTypes).toEqual(['ID3v2.3']);
    expect(native(m, 'TYER')).toEqual(['2021']);
    expect(m.common.artists).toEqual(TAGS.artists);
  });

  it('removes an ID3v1 tag the MP3 came with', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'v1.mp3');
    const src = join(fixtures, 'audio', 'sine-vbr-xing.mp3');
    ffmpegSync(['-v', 'error', '-i', src, '-c', 'copy', '-write_id3v1', '1', file]);
    const v1 = (f: string): string => readFileSync(f).subarray(-128, -125).toString('latin1');
    expect(v1(file)).toBe('TAG');
    expect(await write(file)).toBeNull();
    expect(v1(file)).not.toBe('TAG');
    expect((await parseFile(file)).format.tagTypes).toEqual(['ID3v2.4']);
  });

  // yt-dlp's --embed-chapters puts a video's chapters in the file before Nusic tags it (ADR-483).
  it.each(['mp3', 'm4a', 'opus'] as const)(
    'keeps the chapters in a %s file, for the waveform seek bar',
    async (ext) => {
      const { dir, write } = setup();
      const fixture = FORMATS.find((f) => f.ext === ext)?.fixture ?? '';
      const chapters = [
        { ms: 0, title: 'Intro' },
        { ms: 400, title: 'Verse “one”' },
      ];
      const meta = join(dir, 'meta.txt');
      writeFileSync(
        meta,
        [
          ';FFMETADATA1',
          ...chapters.flatMap((c, i) => [
            '[CHAPTER]',
            'TIMEBASE=1/1000',
            `START=${String(c.ms)}`,
            `END=${String(chapters[i + 1]?.ms ?? 900)}`,
            `title=${c.title}`,
          ]),
        ].join('\n'),
      );
      const file = join(dir, `in.${ext}`);
      ffmpegSync([
        ...['-v', 'error', '-i', join(fixtures, 'audio', fixture), '-i', meta],
        ...['-map', '0:a', '-map_chapters', '1', '-c', 'copy', file],
      ]);
      const ffprobe = join(
        testFfmpegDir() ?? '',
        process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe',
      );
      const deps = {
        tools: { resolve: () => Promise.resolve({ ok: true as const, value: ffprobe }) },
        userData: dir,
      };
      const read = () => readChapters({ path: file, root: dir }, deps, null);
      expect(await read()).toEqual({ ok: true, value: chapters });
      expect(await write(file)).toBeNull();
      expect(await read()).toEqual({ ok: true, value: chapters });
    },
  );

  it('keeps the MP3 Xing/LAME header, so gapless playback still works', async () => {
    const { dir, write } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const before = await parseFile(file, { duration: true });
    expect(await write(file)).toBeNull();
    const after = await parseFile(file, { duration: true });
    expect(readFileSync(file).includes(Buffer.from('Xing'))).toBe(true);
    expect(after.format.duration).toBeCloseTo(before.format.duration ?? 0, 3);
  });

  it('refuses a file outside its folder, through a symlink too, and touches neither', async () => {
    const { dir, write } = setup();
    const outside = mkdtempSync(join(tmpdir(), 'nusic-tags-out-'));
    const file = join(outside, 'x.mp3');
    copyFileSync(join(fixtures, 'audio', 'sine-cbr.mp3'), file);
    const before = readFileSync(file);
    expect(await write(file)).toBe('SECURITY_PATH');
    expect(await write(join(dir, '..', 'x.mp3'))).toBe('SECURITY_PATH');
    if (process.platform !== 'win32') {
      symlinkSync(file, join(dir, 'link.mp3'));
      expect(await write(join(dir, 'link.mp3'))).toBe('SECURITY_PATH');
      // A folder linked out of the root is no way out either.
      symlinkSync(outside, join(dir, 'linked'));
      expect(await write(join(dir, 'linked', 'x.mp3'))).toBe('SECURITY_PATH');
    }
    expect(readFileSync(file).equals(before)).toBe(true);
    expect(readdirSync(outside)).toEqual(['x.mp3']);
  });

  it.skipIf(process.getuid?.() === 0)('refuses a file the user cannot write', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'x.flac');
    copyFileSync(join(fixtures, 'audio', 'sine.flac'), file);
    chmodSync(file, 0o444);
    expect(await write(file)).toBe('TAGS_READONLY');
    expect(readdirSync(dir)).toEqual(['x.flac']);
  });

  it('refuses a playlist posing as audio, and a file with no known extension', async () => {
    const { dir, write } = setup();
    const file = join(dir, 'x.mp3');
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), file);
    const before = readFileSync(file);
    expect(await write(file)).toBe('TAGS_UNSUPPORTED');
    expect(readFileSync(file).equals(before)).toBe(true);
    const wav = join(dir, 'x.wav');
    copyFileSync(join(fixtures, 'audio', 'sine.wav'), wav);
    expect(await write(wav)).toBe('TAGS_UNSUPPORTED');
    expect(tmpFiles(dir)).toEqual([]);
  });

  it('edits in memory where WASI cannot reach the file, up to 128 MB', async () => {
    // A path outside the WASI preopens (a UNC path, a drive mounted later) only exists on
    // Windows; here every path open is refused the way taglib-wasm refuses those.
    const open = TagLib.prototype.open; // eslint-disable-line @typescript-eslint/unbound-method
    vi.spyOn(TagLib.prototype, 'open').mockImplementation(function (this: TagLib, input, o) {
      return typeof input === 'string'
        ? Promise.reject(new FileOperationError('read', 'outside the WASI preopens', input))
        : open.call(this, input, o);
    });
    const { dir, write } = setup();
    const file = planted(dir, 'sine.flac', 'flac');
    const packets = md5(file, false);
    expect(await write(file)).toBeNull();
    const c = (await parseFile(file)).common;
    expect([c.title, c.artists]).toEqual([TAGS.title, TAGS.artists]);
    expect(md5(file, false)).toBe(packets);

    const big = join(dir, 'big.flac');
    copyFileSync(join(fixtures, 'audio', 'sine.flac'), big);
    truncateSync(big, 128 * 2 ** 20 + 1);
    expect(await write(big)).toBe('TAGS_TOO_LARGE');
    expect(tmpFiles(dir)).toEqual([]);
  });
});

const PNG = readFileSync(join(fixtures, 'audio', 'cover.png'));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

/**
 * Every tag value and picture music-metadata reads, by tag type. Frames are listed by ID in a
 * stable order: their order in the file may change, values under one ID keep theirs.
 */
async function tagsOf(file: string): Promise<unknown> {
  const m = await parseFile(file);
  const value = (v: unknown): unknown => {
    if (v && typeof v === 'object' && 'data' in v && v.data instanceof Uint8Array) {
      const { data, ...rest } = v as { data: Uint8Array };
      return { ...rest, sha: sha(data) };
    }
    return v;
  };
  return Object.fromEntries(
    Object.entries(m.native).map(([type, tags]) => [
      type,
      tags
        .map((t) => [t.id, value(t.value)] as const)
        .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
    ]),
  );
}

const ok = (r: TagReply): Extract<TagReply, { ok: true }> => {
  if (!r.ok) throw new Error(r.error);
  return r;
};

describe.skipIf(!testFfmpegDir())('the editor’s writes and their undo (phase-4 §4.6)', () => {
  describe.each(FORMATS)('$ext', ({ ext, fixture }) => {
    it('undo restores every value and picture exactly, other frames and the audio untouched', async () => {
      const { dir, patch } = setup();
      const file = planted(dir, fixture, ext);
      // Two pictures and a split track number, as another tagger might leave them.
      ok(
        await patch(
          file,
          {
            props: { TRACKNUMBER: ['1'], TRACKTOTAL: ['2'], GENRE: ['Ambient', 'Drone'] },
            pictures: [
              { data: PNG, mime: 'image/png', type: 'Artist', description: 'band' },
              { data: JPEG, mime: 'image/jpeg', type: 'FrontCover', description: 'front' },
            ],
          },
          { preserve: true },
        ),
      );
      const original = await tagsOf(file);
      const packets = md5(file, false);

      const edit = ok(
        await patch(
          file,
          {
            props: { TITLE: ['Edited'], ARTIST: ['X', 'Y', 'Z'], TRACKNUMBER: ['7'], GENRE: [] },
            pictures: [{ data: JPEG, mime: 'image/jpeg', type: 'FrontCover', description: '' }],
          },
          { preserve: true },
        ),
      );
      expect(await tagsOf(file)).not.toEqual(original);
      expect(edit.before.pictures).toHaveLength(2);

      ok(
        await patch(
          file,
          { props: edit.before.props, pictures: edit.before.pictures },
          { preserve: true, id3v1: edit.before.id3v1 },
        ),
      );
      expect(await tagsOf(file)).toEqual(original);
      expect(md5(file, false)).toBe(packets);
      if (ext === 'mp3') expect(readFileSync(file).includes('nusic-unknown-frame')).toBe(true);
      if (ext === 'flac') expect(readFileSync(file).includes('NUSInusic-app-block')).toBe(true);
      expect(tmpFiles(dir)).toEqual([]);
    });

    it('a number written alone keeps its total, and the reply has the new size and mtime', async () => {
      const { dir, patch } = setup();
      const file = planted(dir, fixture, ext);
      const r = ok(await patch(file, { props: { TRACKNUMBER: ['3'] }, pictures: null }));
      const c = (await parseFile(file)).common;
      expect([c.trackNumber, c.trackTotal]).toEqual([3, 2]); // the fixtures are track 1 of 2
      const st = statSync(file);
      expect([r.size, r.mtimeMs]).toEqual([st.size, Math.floor(st.mtimeMs)]);
    });
  });

  it('keeps an ID3v2.3 tag at 2.3 and an ID3v1 tag up to date; undo puts its bytes back', async () => {
    const { dir, patch } = setup();
    const file = join(dir, 'v23.mp3');
    const src = join(fixtures, 'audio', 'sine-vbr-xing.mp3');
    ffmpegSync([
      '-v',
      'error',
      '-i',
      src,
      '-c',
      'copy',
      '-id3v2_version',
      '3',
      '-write_id3v1',
      '1',
      file,
    ]);
    const v1 = (): Buffer => readFileSync(file).subarray(-128);
    const oldV1 = Buffer.from(v1());
    const original = await tagsOf(file);
    // id3v2Version 4 is the setting; the file's own 2.3 wins.
    const edit = ok(
      await patch(file, { props: { TITLE: ['Edited'] }, pictures: null }, { preserve: true }),
    );
    const m = await parseFile(file);
    expect(m.format.tagTypes).toEqual(['ID3v2.3', 'ID3v1']);
    expect(v1().toString('latin1', 3, 9)).toBe('Edited');
    expect(Buffer.from(edit.before.id3v1 ?? []).equals(oldV1)).toBe(true);

    ok(
      await patch(
        file,
        { props: edit.before.props, pictures: null },
        { preserve: true, id3v1: edit.before.id3v1 },
      ),
    );
    expect(v1().equals(oldV1)).toBe(true);
    expect(await tagsOf(file)).toEqual(original);
  });

  it('a staged write asks main before the new file replaces the old, and No keeps the old', async () => {
    const { dir } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    const bytes = readFileSync(file);
    const asked: { same: boolean; staged: number; before: unknown }[] = [];
    const run = (go: boolean): Promise<unknown> =>
      new Promise((resolve) => {
        const take = taggerPort((m) => {
          if ('staged' in m) {
            asked.push({
              same: readFileSync(file).equals(bytes),
              staged: tmpFiles(dir).length,
              before: m.staged.props,
            });
            take({ id: m.id, commit: go });
          } else resolve(m);
        });
        take({
          id: 1,
          path: file,
          within: dir,
          patch: { props: { TITLE: ['Staged'] }, pictures: null },
          id3v2Version: 4,
          preserve: true,
          id3v1: null,
          staged: true,
        });
      });
    expect(await run(false)).toEqual({ id: 1, ok: false, error: 'TAGS_FAILED' });
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(tmpFiles(dir)).toEqual([]);
    expect(await run(true)).toMatchObject({ id: 1, ok: true });
    expect((await parseFile(file)).common.title).toBe('Staged');
    // Each time, the new file was on disk beside the untouched old one, with what it replaces.
    expect(asked).toEqual([
      { same: true, staged: 1, before: expect.any(Object) as unknown },
      { same: true, staged: 1, before: expect.any(Object) as unknown },
    ]);
  });

  it('adds no ID3v1 tag to a file that has none', async () => {
    const { dir, patch } = setup();
    const file = planted(dir, 'sine-vbr-xing.mp3', 'mp3');
    ok(await patch(file, { props: { TITLE: ['Edited'] }, pictures: null }, { preserve: true }));
    expect((await parseFile(file)).format.tagTypes).toEqual(['ID3v2.4']);
  });

  it(
    'a kill at any moment of a write leaves the old file or the new one, byte for byte',
    { timeout: 120_000 },
    async () => {
      const { dir } = setup();
      const src = join(fixtures, 'audio', 'seek.flac'); // 13 MB, so a write takes a while
      const job = (path: string): TagJob => ({
        id: 1,
        path,
        within: dir,
        patch: patchOf(TAGS),
        id3v2Version: 4,
        preserve: true,
        id3v1: null,
      });
      const old = readFileSync(src);
      // The new bytes: TagLib writes the same file the same way every time.
      const written = async (): Promise<Buffer> => {
        const ref = join(dir, `ref-${randomUUID()}.flac`);
        copyFileSync(src, ref);
        ok(await writeTags(job(ref)));
        return readFileSync(ref);
      };
      await written(); // warms taglib-wasm up for the timing below
      const start = performance.now();
      const fresh = await written();
      const ms = performance.now() - start;
      expect((await written()).equals(fresh)).toBe(true);

      const TRIALS = 16;
      const seen = { old: 0, new: 0 };
      for (let i = 0; i < TRIALS; i++) {
        const file = join(dir, `trial-${String(i)}.flac`);
        copyFileSync(src, file);
        const child = await forkedTagger();
        const warm = join(dir, `warm-${String(i)}.flac`);
        copyFileSync(join(fixtures, 'audio', 'sine.flac'), warm);
        child.send(job(warm));
        await once(child, 'message'); // taglib-wasm is loaded: the next job starts at once
        const done = once(child, 'message');
        child.send(job(file));
        // From before the write starts to well after it should have ended. The last kill waits for
        // the child's reply: a forked write is slower than the in-process one timed above (Windows).
        if (i === TRIALS - 1) await done;
        else await new Promise((r) => setTimeout(r, (ms * 2 * i) / (TRIALS - 1)));
        const exited = once(child, 'exit');
        child.kill('SIGKILL');
        await exited;
        const now = readFileSync(file);
        const which = now.equals(old) ? 'old' : now.equals(fresh) ? 'new' : 'corrupt';
        expect(which, `trial ${String(i)}`).not.toBe('corrupt');
        if (which !== 'corrupt') seen[which]++;
      }
      // Kills landed on both sides of the rename.
      expect(seen.old).toBeGreaterThan(0);
      expect(seen.new).toBeGreaterThan(0);
    },
  );
});
