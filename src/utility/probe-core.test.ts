// The Doctor's prober (phase-4 §4.8): where audio frames are, which MP3s lack a seek header, an
// audio hash a tag edit doesn't change, and the seek-header splice with its undo (ADR-291, 293).
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { id3v24 } from '../../scripts/lib/id3';
import { ffmpegSync, testFfmpegDir } from '../../tests/fixtures/fake-tools/install';
import { remuxArgs } from '../main/doctor/ffmpeg';
import { probeFile, spliceFile, type ProbeReply } from './probe-core';

const audio = join(import.meta.dirname, '../../tests/fixtures/generated/audio');
const ffmpegDir = testFfmpegDir();

async function probe(path: string, within = audio): Promise<Extract<ProbeReply, { ok: true }>> {
  const r = await probeFile({ id: 1, path, within }, true);
  if (!r.ok) throw new Error(`not probed: ${path}`);
  return r;
}

describe('probeFile', () => {
  it('reads the seek header of each generated MP3', async () => {
    const header = async (f: string): Promise<string | undefined> =>
      (await probe(join(audio, f))).mp3?.header;
    expect(await header('sine-vbr-xing.mp3')).toBe('xing');
    expect(await header('sine-cbr.mp3')).toBe('info');
    expect(await header('sine-vbr-noxing.mp3')).toBe('none');
    expect(await header('seek-vbr-noxing.mp3')).toBe('none');
    expect((await probe(join(audio, 'sine.flac'))).mp3).toBeNull();
  });

  it('hashes the audio frames only: new tags, same hash; other audio, another', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-probe-'));
    const plain = readFileSync(join(audio, 'sine-vbr-noxing.mp3'));
    const start = (await probe(join(audio, 'sine-vbr-noxing.mp3'))).mp3?.at ?? 0;
    const frames = plain.subarray(start);
    // A new ID3v2 tag in front and an ID3v1 tag behind.
    const v1 = Buffer.alloc(128);
    v1.write('TAG', 'latin1');
    writeFileSync(
      join(dir, 'tagged.mp3'),
      Buffer.concat([id3v24({ title: 'Other', artist: 'Someone' }), frames, v1]),
    );
    const files = ['sine-vbr-noxing.mp3', 'sine.flac', 'sine.ogg', 'sine.opus', 'sine.m4a'];
    files.push('sine.wav');
    const hashes = await Promise.all(files.map(async (f) => (await probe(join(audio, f))).hash));
    expect((await probe(join(dir, 'tagged.mp3'), dir)).hash).toBe(hashes[0]);
    expect(new Set(hashes).size).toBe(files.length);
    expect(hashes.every((h) => /^[0-9a-f]{64}$/.test(h ?? ''))).toBe(true);
  });

  it('refuses a file outside its folder, and one it cannot parse', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-probe-'));
    const r = await probeFile({ id: 7, path: join(audio, 'sine.flac'), within: dir }, true);
    expect(r).toEqual({ id: 7, ok: false });
    writeFileSync(join(dir, 'junk.flac'), 'not a flac file at all');
    expect((await probeFile({ id: 8, path: join(dir, 'junk.flac'), within: dir }, true)).ok).toBe(
      false,
    );
  });
});

describe.runIf(ffmpegDir)('the seek-header splice', () => {
  const setup = () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-splice-'));
    const lib = join(dir, 'lib');
    const work = join(dir, 'work');
    mkdirSync(lib);
    mkdirSync(work);
    const file = join(lib, 'a.mp3');
    // Tags in front, as a real file has them; the remux drops them, the splice keeps them.
    const bytes = Buffer.concat([
      id3v24({ title: 'Kept', artist: 'Tags' }),
      readFileSync(join(audio, 'seek-vbr-noxing.mp3')),
    ]);
    writeFileSync(file, bytes);
    // What the Doctor runs (remuxArgs), as the test's ffmpeg takes it.
    const remux = (src: string, out: string): void => {
      ffmpegSync(remuxArgs(src, out));
    };
    return { lib, work, file, bytes, remux };
  };

  it('puts the remux header in front of the same frames, and undo takes it out byte for byte', async () => {
    const { lib, work, file, bytes, remux } = setup();
    const before = await probe(file, lib);
    remux(file, join(work, 'r.mp3'));
    const from = { path: join(work, 'r.mp3'), within: work };
    const put = await spliceFile({ id: 1, path: file, within: lib, from, cut: null });
    if (!put.ok) throw new Error(put.error);
    const after = await probe(file, lib);
    expect(after.mp3?.header).toBe('xing');
    expect(after.mp3?.at).toBe(before.mp3?.at); // after the same tags
    expect(after.hash).toBe(before.hash); // the same audio
    const at = before.mp3?.at ?? 0;
    expect(readFileSync(file).subarray(0, at)).toEqual(bytes.subarray(0, at)); // its tags
    // A second fix finds the header there and writes nothing.
    expect(await spliceFile({ id: 2, path: file, within: lib, from, cut: null })).toMatchObject({
      ok: false,
      error: 'changed',
    });

    expect(
      await spliceFile({ id: 3, path: file, within: lib, from: null, cut: '0'.repeat(64) }),
    ).toMatchObject({ ok: false, error: 'changed' });
    expect(await spliceFile({ id: 4, path: file, within: lib, from: null, cut: put.sha })).toEqual({
      id: 4,
      ok: true,
      sha: put.sha,
    });
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  it('writes nothing when the remux is of other audio, or the file is outside its folder', async () => {
    const { lib, work, file, bytes, remux } = setup();
    copyFileSync(join(audio, 'sine-vbr-noxing.mp3'), join(work, 'other.mp3'));
    remux(join(work, 'other.mp3'), join(work, 'r.mp3'));
    const from = { path: join(work, 'r.mp3'), within: work };
    expect(await spliceFile({ id: 1, path: file, within: lib, from, cut: null })).toMatchObject({
      ok: false,
      error: 'changed',
    });
    expect(await spliceFile({ id: 2, path: file, within: work, from, cut: null })).toMatchObject({
      ok: false,
      error: 'path',
    });
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });
});
