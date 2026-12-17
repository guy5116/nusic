import { createHash } from 'node:crypto';
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { id3v24 } from '../../scripts/lib/id3';
import { hostileTitles } from '../../tests/fixtures/hostile';
import type { ScanJob, ScannerMessage } from '../shared/scanner-protocol';
import { sniffAudio } from '../shared/audio-magic';
import { looksLikeAudio, readFile, runJob, walk } from './scan-core';

const audio = join(import.meta.dirname, '../../tests/fixtures/generated/audio');
const hostile = join(import.meta.dirname, '../../tests/fixtures/generated/hostile');

describe('walk', () => {
  it('follows links that stay inside the root, skips ones that leave it, and survives loops', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-walk-'));
    const root = join(dir, 'root');
    mkdirSync(join(root, 'a/b'), { recursive: true });
    mkdirSync(join(root, '.Trash-1000'));
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(root, 'a/b/song.mp3'), 'x');
    writeFileSync(join(root, 'a/._song.mp3'), 'x');
    writeFileSync(join(root, 'a/.nusic-tmp-0f3c-song.mp3'), 'x'); // a tag write in progress
    writeFileSync(join(root, '.Trash-1000/gone.mp3'), 'x');
    writeFileSync(join(root, 'notes.txt'), 'x');
    writeFileSync(join(dir, 'outside/secret.mp3'), 'x');
    symlinkSync(join(dir, 'outside'), join(root, 'escape'));
    symlinkSync(join(dir, 'outside/secret.mp3'), join(root, 'secret.mp3'));
    symlinkSync(root, join(root, 'a/b/loop'));
    symlinkSync(join(root, 'a'), join(root, 'alias'));
    symlinkSync(join(root, 'a/b/song.mp3'), join(root, 'again.mp3'));
    symlinkSync(join(root, 'nowhere.mp3'), join(root, 'dangling.mp3'));

    const rels = (await walk(root)).map((e) => e.rel);
    // The file is reached three ways (real, linked folder, linked file); its real path wins.
    expect(rels).toEqual(['a/b/song.mp3']);
  });

  it('deletes temp files an interrupted write left over an hour ago, and only those', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nusic-walk-'));
    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const uuid = (n: number): string => `${String(n).repeat(8)}-1111-2222-3333-444455556666`;
    const oldTmp = `.nusic-tmp-${uuid(1)}-a.mp3`;
    const newTmp = `.nusic-tmp-${uuid(2)}-b.mp3`;
    const usersOwn = '.nusic-tmp-notes.mp3'; // the prefix, but not the tagger's shape
    for (const name of [oldTmp, newTmp, usersOwn, 'song.mp3', '.hidden.mp3'])
      writeFileSync(join(root, name), 'x');
    for (const name of [oldTmp, usersOwn, 'song.mp3', '.hidden.mp3'])
      utimesSync(join(root, name), old, old);
    await walk(root);
    expect(readdirSync(root).sort()).toEqual([newTmp, usersOwn, '.hidden.mp3', 'song.mp3'].sort());
  });

  it('keeps a link to a file inside the root that is not reachable otherwise', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-walk-'));
    const root = join(dir, 'root');
    mkdirSync(join(root, '.hidden'), { recursive: true });
    writeFileSync(join(root, '.hidden/x.flac'), 'x');
    symlinkSync(join(root, '.hidden/x.flac'), join(root, 'x.flac'));
    expect((await walk(root)).map((e) => e.rel)).toEqual(['x.flac']);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'lists a folder it cannot open, unchanged on the next scan',
    async () => {
      const root = mkdtempSync(join(tmpdir(), 'nusic-closed-'));
      mkdirSync(join(root, 'Private'));
      writeFileSync(join(root, 'Private/a.mp3'), 'x');
      chmodSync(join(root, 'Private'), 0o000);
      try {
        const [entry] = await walk(root);
        expect(entry).toMatchObject({ rel: 'Private', size: 0, mtimeMs: 0, folder: true });
        if (entry) expect((await readFile(entry)).error).toBe('folder_unreadable');
        const messages: ScannerMessage[] = [];
        const known: [string, number, number][] = [['Private', 0, 0]];
        await runJob({ t: 'scan', root, known, isolate: [], art: [], covers: [] }, (m) =>
          messages.push(m),
        );
        expect(messages[0]).toMatchObject({ t: 'walked', vanished: [], toParse: 0 });
      } finally {
        chmodSync(join(root, 'Private'), 0o755);
      }
    },
  );

  it('fails for a missing root (the caller treats it as unreachable)', async () => {
    await expect(walk(join(tmpdir(), 'nusic-does-not-exist'))).rejects.toThrow();
  });
});

describe('runJob', () => {
  it('reports every file exactly once across many batches', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nusic-batches-'));
    for (let i = 0; i < 1234; i++) writeFileSync(join(root, `${String(i)}.mp3`), 'not audio');
    const messages: ScannerMessage[] = [];
    // Clone like postMessage does, so later mutation cannot hide a lost record.
    await runJob({ t: 'scan', root, known: [], isolate: [], art: [], covers: [] }, (m) =>
      messages.push(structuredClone(m)),
    );
    const rels = messages.flatMap((m) =>
      m.t === 'batch' ? (m.records as { rel: string }[]).map((r) => r.rel) : [],
    );
    expect(rels.length).toBe(1234);
    expect(new Set(rels).size).toBe(1234);
    expect(messages.filter((m) => m.t === 'batch').length).toBe(3);
    expect(messages.at(0)?.t).toBe('walked');
    expect(messages.at(-1)?.t).toBe('done');
  });
});

describe('magic bytes', () => {
  it('accepts every generated audio format, with or without ID3 tags', async () => {
    for (const f of [
      'sine-cbr.mp3',
      'sine-vbr-xing.mp3',
      'sine.flac',
      'sine.m4a',
      'sine.ogg',
      'sine.opus',
      'sine.wav',
    ]) {
      expect(await looksLikeAudio(join(audio, f)), f).toBe(true);
    }
  });

  it('reads the formats played from a transcode as tracks (phase-4 §4.4)', async () => {
    const dir = join(audio, '../fallback');
    const read = (rel: string) =>
      readFile({ rel, abs: join(dir, rel), size: 1, mtimeMs: 1 }).then((r) => [
        r.error,
        r.tags?.title,
      ]);
    for (const f of ['alac.m4a', 'aiff.aiff', 'wma.wma', 'wavpack.wv'])
      expect(await read(f)).toEqual([null, `Fallback ${f.slice(0, f.indexOf('.'))}`]);
    // ALAC hides in .m4a: the codec tells it apart (fallbackOf).
    const alac = await readFile({
      rel: 'alac.m4a',
      abs: join(dir, 'alac.m4a'),
      size: 1,
      mtimeMs: 1,
    });
    expect(alac.tags?.codec).toBe('ALAC');
  });

  it('rejects a playlist or text file posing as audio', async () => {
    expect(await looksLikeAudio(join(hostile, 'playlist-as-audio.mp3'))).toBe(false);
    expect(sniffAudio(new TextEncoder().encode('#EXTM3U\n/etc/passwd'))).toBe(false);
    expect(sniffAudio(new Uint8Array())).toBe(false);
    // A JPEG (SOI, APP0 "JFIF", APP2 ICC) renamed to .mp3 no longer passes for MPEG audio.
    const jpeg = [0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00];
    const icc = [0xff, 0xe2, 0x0c, 0x58, 0x49, 0x43, 0x43];
    expect(sniffAudio(Uint8Array.from([...jpeg, ...icc, ...new Array<number>(64).fill(0)]))).toBe(
      false,
    );
  });

  it('classifies unreadable, non-audio and corrupt files', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-read-'));
    const entry = (name: string) => ({ rel: name, abs: join(dir, name), size: 1, mtimeMs: 1 });
    // A STREAMINFO block with an impossible length.
    const damaged = Buffer.concat([Buffer.from('fLaC'), Buffer.from([0, 0xff, 0xff, 0xff])]);
    writeFileSync(join(dir, 'fake.flac'), Buffer.concat([damaged, Buffer.alloc(20, 1)]));
    // Magic bytes alone are not audio.
    writeFileSync(
      join(dir, 'empty.flac'),
      Buffer.concat([Buffer.from('fLaC'), Buffer.alloc(64, 7)]),
    );
    copyFileSync(join(hostile, 'playlist-as-audio.mp3'), join(dir, 'p.mp3'));
    writeFileSync(join(dir, 'x.mpc'), 'x');
    expect((await readFile(entry('gone.mp3'))).error).toBe('unreadable');
    expect((await readFile(entry('p.mp3'))).error).toBe('not_audio');
    expect((await readFile(entry('x.mpc'))).error).toBe('unsupported');
    expect((await readFile(entry('fake.flac'))).error).toBe('corrupt');
    expect((await readFile(entry('empty.flac'))).error).toBe('not_audio');
  });

  it('reads hostile tags as plain text, clipping long ones', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-hostile-'));
    const frames = readFileSync(join(audio, 'gapless-1.mp3'));
    for (const [i, title] of hostileTitles.entries()) {
      const f = join(dir, `${String(i)}.mp3`);
      writeFileSync(f, Buffer.concat([id3v24({ title, artist: title, album: title }), frames]));
      const r = await readFile({ rel: `${String(i)}.mp3`, abs: f, size: 1, mtimeMs: 1 });
      expect(r.error, title).toBeNull();
      expect((r.tags?.title ?? '').length, title).toBeLessThanOrEqual(1000);
    }
    // The generated hostile-title files carry tags but no audio frames.
    expect(
      (await readFile({ rel: 'x.mp3', abs: join(hostile, 'title-00.mp3'), size: 1, mtimeMs: 1 }))
        .error,
    ).toBe('not_audio');
  });

  it('keeps "AC/DC" whole in an ID3v2.3 artist frame (Nusic splits artists itself), and a genre with ";"', async () => {
    // ID3v2.3: plain 32-bit frame sizes; "/" is its multi-value separator.
    const frame = (id: string, text: string): Buffer => {
      const body = Buffer.concat([Buffer.from([0]), Buffer.from(text, 'latin1')]);
      const size = Buffer.alloc(4);
      size.writeUInt32BE(body.length);
      return Buffer.concat([Buffer.from(id, 'latin1'), size, Buffer.from([0, 0]), body]);
    };
    const frames = Buffer.concat([
      frame('TIT2', 'Thunderstruck'),
      frame('TPE1', 'AC/DC'),
      frame('TCON', 'Rock; Roll'),
    ]);
    const header = Buffer.from([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, frames.length]);
    const dir = mkdtempSync(join(tmpdir(), 'nusic-id3v23-'));
    const f = join(dir, 'acdc.mp3');
    writeFileSync(f, Buffer.concat([header, frames, readFileSync(join(audio, 'gapless-1.mp3'))]));
    const r = await readFile({ rel: 'acdc.mp3', abs: f, size: 1, mtimeMs: 1 });
    expect(r.tags?.artist).toBe('AC/DC');
    expect(r.tags?.artists.length ?? 0).toBeLessThanOrEqual(1);
    expect(r.tags?.genres).toEqual(['Rock; Roll']);
  });
});

describe('pass 2: covers', () => {
  const frames = readFileSync(join(audio, 'gapless-1.mp3'));
  const png = readFileSync(join(audio, 'cover.png'));
  const jpg = readFileSync(join(audio, 'cover.jpg'));
  const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');
  const song = (cover?: Buffer): Buffer =>
    Buffer.concat([
      id3v24({ title: 't', ...(cover ? { cover: { mime: 'image/png', data: cover } } : {}) }),
      frames,
    ]);
  interface Rec {
    rel: string;
    art: string;
    hash: string | null;
  }

  async function run(root: string, prev: ScannerMessage[] = [], art?: [string, string | null][]) {
    const messages: ScannerMessage[] = [];
    const before = prev.flatMap((m) => (m.t === 'covers' ? (m.records as Rec[]) : []));
    const known = (await walk(root)).map((e): [string, number, number] => [
      e.rel,
      e.size,
      e.mtimeMs,
    ]);
    await runJob(
      {
        t: 'scan',
        root,
        known: prev.length ? known : [],
        isolate: [],
        art: art ?? before.map((r): [string, string | null] => [r.rel, r.art]),
        covers: prev.flatMap((m) =>
          m.t === 'covers' ? (m.images as { hash: string }[]).map((i) => i.hash) : [],
        ),
      },
      (m) => messages.push(structuredClone(m)),
    );
    const covers = messages.filter((m) => m.t === 'covers');
    return {
      messages,
      records: Object.fromEntries(
        covers.flatMap((m) => (m.records as Rec[]).map((r) => [r.rel, r])),
      ),
      images: covers.flatMap((m) => m.images as { hash: string; bytes: Uint8Array }[]),
    };
  }

  function library(): string {
    const root = mkdtempSync(join(tmpdir(), 'nusic-covers-'));
    for (const d of ['A', 'B', 'C', 'D']) mkdirSync(join(root, d));
    writeFileSync(join(root, 'A/01.mp3'), song(png));
    writeFileSync(join(root, 'A/02.mp3'), song(png));
    writeFileSync(join(root, 'A/folder.jpg'), jpg); // embedded art wins
    writeFileSync(join(root, 'B/01.mp3'), song());
    writeFileSync(join(root, 'B/front.png'), png);
    writeFileSync(join(root, 'B/Cover.JPG'), jpg); // cover before folder before front
    writeFileSync(join(root, 'C/01.mp3'), song());
    const huge = Buffer.alloc(20 * 1024 * 1024 + 1);
    png.copy(huge);
    writeFileSync(join(root, 'C/cover.png'), huge); // over the limit: skipped
    writeFileSync(join(root, 'C/folder.gif'), 'not an image');
    writeFileSync(join(root, 'D/01.mp3'), song());
    return root;
  }

  it('takes covers from tags first, then the best folder image, and sends each image once', async () => {
    const root = library();
    const { messages, records, images } = await run(root);
    const dirArt = expect.stringMatching(/^dir:[0-9a-f]{16}$/) as string;
    expect(records).toEqual({
      'A/01.mp3': { rel: 'A/01.mp3', art: 'tag', hash: sha(png) },
      'A/02.mp3': { rel: 'A/02.mp3', art: 'tag', hash: sha(png) },
      'B/01.mp3': { rel: 'B/01.mp3', art: dirArt, hash: sha(jpg) },
      'C/01.mp3': { rel: 'C/01.mp3', art: dirArt, hash: null },
      'D/01.mp3': { rel: 'D/01.mp3', art: 'dir:', hash: null },
    });
    // The original bytes, untouched, once per hash.
    expect(images.map((i) => i.hash).sort()).toEqual([sha(png), sha(jpg)].sort());
    for (const i of images) expect(sha(i.bytes)).toBe(i.hash);
    // Folder images are not tracks, and pass 2 announces each file for crash attribution.
    expect(messages.find((m) => m.t === 'walked')).toMatchObject({ total: 5 });
    expect(messages.filter((m) => m.t === 'file' && m.pass === 2)).toHaveLength(5);
    expect(messages.at(-1)?.t).toBe('done');
  });

  it('looks again only at tracks never looked at, or whose folder images changed', async () => {
    const root = library();
    const first = await run(root);
    expect((await run(root, first.messages)).records).toEqual({});

    // A new folder image for D; A/02 lost its state (say, an older database).
    writeFileSync(join(root, 'D/folder.jpg'), jpg);
    const art = Object.values(first.records).map((r): [string, string | null] => [
      r.rel,
      r.rel === 'A/02.mp3' ? null : r.art,
    ]);
    const again = await run(root, first.messages, art);
    expect(Object.keys(again.records).sort()).toEqual(['A/02.mp3', 'D/01.mp3']);
    expect(again.records['D/01.mp3']).toMatchObject({ hash: sha(jpg) });
    expect(again.images).toEqual([]); // main has both already
  });
});

describe('durations (ADR-018)', () => {
  it.each(['sine-vbr-noxing.mp3', 'sine.ogg', 'sine.opus', 'sine-cbr.mp3', 'sine.flac'])(
    '%s gets a duration within 60 ms of 3 s',
    async (name) => {
      const abs = join(audio, name);
      const r = await readFile({ rel: name, abs, size: 1, mtimeMs: 1 });
      expect(r.error).toBeNull();
      expect(Math.abs((r.tags?.durationMs ?? 0) - 3000)).toBeLessThanOrEqual(60);
    },
  );
});

describe('lyrics (phase-4 §4.7, ADR-281)', () => {
  const frames = readFileSync(join(audio, 'gapless-1.mp3'));
  const entryOf = async (dir: string, name: string) => {
    const e = (await walk(dir)).find((x) => x.rel === name);
    if (!e) throw new Error(`${name} not walked`);
    return e;
  };
  const read = async (dir: string, name: string) => readFile(await entryOf(dir, name));

  it('reads unsynced, synced and LRC-in-USLT lyrics from the tags, as text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-lyrics-'));
    writeFileSync(
      join(dir, 'plain.mp3'),
      Buffer.concat([id3v24({ title: 'p', lyrics: 'One\r\n\r\n\r\n<b>Two</b>' }), frames]),
    );
    writeFileSync(
      join(dir, 'sylt.mp3'),
      Buffer.concat([
        id3v24({
          title: 's',
          lyrics: 'Plain words',
          syncedLyrics: [
            [2000, 'Second'],
            [500, 'First'],
          ],
        }),
        frames,
      ]),
    );
    writeFileSync(
      join(dir, 'lrc.mp3'),
      Buffer.concat([id3v24({ title: 'l', lyrics: '[00:01.00]Timed\n[00:03.50]Lines' }), frames]),
    );
    expect((await read(dir, 'plain.mp3')).tags?.lyrics).toEqual({
      synced: false,
      lines: [
        { ms: null, text: 'One' },
        { ms: null, text: '' },
        { ms: null, text: '<b>Two</b>' },
      ],
    });
    expect((await read(dir, 'sylt.mp3')).tags?.lyrics).toEqual({
      synced: true,
      lines: [
        { ms: 500, text: 'First' },
        { ms: 2000, text: 'Second' },
      ],
    });
    expect((await read(dir, 'lrc.mp3')).tags?.lyrics).toEqual({
      synced: true,
      lines: [
        { ms: 1000, text: 'Timed' },
        { ms: 3500, text: 'Lines' },
      ],
    });
  });

  it('joins a SYLT frame timed by the word into lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-lyrics-'));
    const words: [number, string][] = [
      [100, 'Strang'],
      [300, 'ers '],
      [500, 'in'],
      [900, '\nthe '],
      [1100, 'night'],
    ];
    writeFileSync(
      join(dir, 'w.mp3'),
      Buffer.concat([id3v24({ title: 'w', syncedLyrics: words }), frames]),
    );
    expect((await read(dir, 'w.mp3')).tags?.lyrics?.lines).toEqual([
      { ms: 100, text: 'Strangers in' },
      { ms: 900, text: 'the night' },
    ]);
  });

  it('reads the .lrc beside a file, in any encoding, and sees it change', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nusic-lyrics-'));
    mkdirSync(join(root, 'A'));
    copyFileSync(join(audio, 'sine.flac'), join(root, 'A/Song.flac'));
    copyFileSync(join(audio, 'sine.flac'), join(root, 'A/Other.flac'));
    // Latin-1, as older tools write it
    writeFileSync(join(root, 'A/Song.LRC'), Buffer.from([...Buffer.from('[00:01.00]Caf'), 0xe9]));
    expect((await walk(root)).map((e) => e.rel)).toEqual(['A/Other.flac', 'A/Song.flac']);
    const song = await read(root, 'A/Song.flac');
    expect(song.lrc?.lyrics).toEqual({ synced: true, lines: [{ ms: 1000, text: 'Café' }] });
    expect(song.lrc?.sig).toMatch(/^\d+:\d+$/);
    expect((await read(root, 'A/Other.flac')).lrc).toBeNull();

    // A rescan reads a track again when its .lrc changes, and only then.
    const scan = async (known: ScanJob['known']) => {
      const messages: ScannerMessage[] = [];
      await runJob({ t: 'scan', root, known, isolate: [], art: [], covers: [] }, (m) =>
        messages.push(m),
      );
      return messages.flatMap((m) =>
        m.t === 'batch' ? (m.records as { rel: string }[]).map((r) => r.rel) : [],
      );
    };
    const known = (await walk(root)).map((e): ScanJob['known'][number] => [
      e.rel,
      e.size,
      e.mtimeMs,
      e.rel === 'A/Song.flac' ? (song.lrc?.sig ?? null) : null,
    ]);
    expect(await scan(known)).toEqual([]);
    writeFileSync(join(root, 'A/Song.LRC'), '[00:01.00]Changed, longer\n');
    writeFileSync(join(root, 'A/Other.lrc'), 'Plain\n');
    expect((await scan(known)).sort()).toEqual(['A/Other.flac', 'A/Song.flac']);
    // A "Couldn't import" entry carries no signature and is not read again for its .lrc.
    expect(await scan(known.map(([rel, size, mtime]) => [rel, size, mtime]))).toEqual([]);
  });

  it('leaves an oversized .lrc unread', async () => {
    const root = mkdtempSync(join(tmpdir(), 'nusic-lyrics-'));
    copyFileSync(join(audio, 'sine.flac'), join(root, 'big.flac'));
    writeFileSync(join(root, 'big.lrc'), Buffer.alloc(2 * 1024 * 1024, 0x61));
    expect((await read(root, 'big.flac')).lrc).toMatchObject({ lyrics: null });
  });
});
