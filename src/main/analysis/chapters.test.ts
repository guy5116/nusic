// Chapter markers for the waveform seek bar (phase-7 §7.3, ADR-481): ffprobe's chapter list from
// MP3 (ID3v2 CHAP), M4A and Opus files ffmpeg wrote here, and its JSON read defensively. A file
// that fails the threat-5 check never reaches ffprobe.
import { copyFileSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../../shared/result';
import { ffmpegSync, testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import { chapterArgs, parseChapters, readChapters } from './chapters';

const ffmpegDir = testFfmpegDir();
const ffprobe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffprobe.exe' : 'ffprobe');
const fixtures = join(import.meta.dirname, '../../../tests/fixtures/generated');

function setup() {
  const root = mkdtempSync(join(tmpdir(), 'nusic-chapters-'));
  const resolve = vi.fn(() => Promise.resolve(ok(ffprobe)));
  return { root, deps: { tools: { resolve }, userData: root }, resolve };
}

describe('parseChapters', () => {
  const json = (chapters: unknown): string => JSON.stringify({ chapters });

  it('keeps starts within the track, in order, one per start, titles trimmed of controls', () => {
    expect(
      parseChapters(
        json([
          { start_time: '30.5', tags: { title: ' Ver\u0007se\u009b ' } },
          { start_time: '0.000000', tags: { title: 'Intro' } },
          { start_time: '30.5', tags: { title: 'Again' } },
          { start_time: '-1', tags: { title: 'Before' } },
          { start_time: '90', tags: { title: 'After the end' } },
          { start_time: 'N/A' },
          { start_time: '45' },
        ]),
        60_000,
      ),
    ).toEqual([
      { ms: 0, title: 'Intro' },
      { ms: 30_500, title: 'Verse' },
      { ms: 45_000, title: '' },
    ]);
  });

  it('reads nothing from output that is not ffprobe’s chapter list', () => {
    expect(parseChapters('not json', null)).toEqual([]);
    expect(parseChapters(json('nope'), null)).toEqual([]);
    expect(parseChapters('{}', null)).toEqual([]);
    expect(parseChapters(json([{ start_time: 1 }]), null)).toEqual([]);
  });

  it('caps the count and the title length, never splitting a character', () => {
    const many = Array.from({ length: 600 }, (_, i) => ({
      start_time: String(i),
      tags: { title: '🎵'.repeat(300) },
    }));
    const r = parseChapters(json(many), null);
    expect(r).toHaveLength(500);
    expect(Array.from(r[0]?.title ?? '')).toHaveLength(200);
    expect(r[0]?.title.endsWith('🎵')).toBe(true);
  });

  it('passes the protocol whitelist and the demuxer before the file, which comes last', () => {
    const args = chapterArgs('mp3', '/m/a.mp3');
    expect(
      args.slice(args.indexOf('-protocol_whitelist'), args.indexOf('-protocol_whitelist') + 2),
    ).toEqual(['-protocol_whitelist', 'file,pipe']);
    expect(args.slice(args.indexOf('-f'), args.indexOf('-f') + 2)).toEqual(['-f', 'mp3']);
    expect(args.at(-1)).toBe('/m/a.mp3');
  });
});

describe.skipIf(!ffmpegDir)('readChapters (ffprobe)', () => {
  const meta = [
    ';FFMETADATA1',
    ...[
      [0, 'Intro'],
      [4000, 'Verse “one” = ü'],
      [7000, 'Outro'],
    ].flatMap(([start, title]) => [
      '[CHAPTER]',
      'TIMEBASE=1/1000',
      `START=${String(start)}`,
      `END=${String(Number(start) + 3000)}`,
      `title=${String(title)}`,
    ]),
  ].join('\n');

  it.each(['mp3', 'm4a', 'opus'])('reads a %s file’s chapters', async (ext) => {
    const { root, deps } = setup();
    writeFileSync(join(root, 'meta.txt'), meta);
    const file = join(root, `song.${ext}`);
    ffmpegSync([
      ...['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=300:duration=10'],
      ...['-i', join(root, 'meta.txt'), '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1'],
      file,
    ]);
    const r = await readChapters({ path: file, root }, deps, 10_000);
    expect(r).toEqual(
      ok([
        { ms: 0, title: 'Intro' },
        { ms: 4000, title: 'Verse “one” = ü' },
        { ms: 7000, title: 'Outro' },
      ]),
    );
  });

  it('reads none from a file without chapters', async () => {
    const { root, deps } = setup();
    copyFileSync(join(fixtures, 'audio', 'sine-cbr.mp3'), join(root, 'a.mp3'));
    expect(await readChapters({ path: join(root, 'a.mp3'), root }, deps, null)).toEqual(ok([]));
  });

  it('refuses a playlist posing as audio without resolving ffprobe', async () => {
    const { root, deps, resolve } = setup();
    copyFileSync(join(fixtures, 'hostile', 'playlist-as-audio.mp3'), join(root, 'p.mp3'));
    const r = await readChapters({ path: join(root, 'p.mp3'), root }, deps, null);
    expect(r).toMatchObject({ ok: false, error: { code: 'ANALYSIS_UNSUPPORTED' } });
    expect(resolve).not.toHaveBeenCalled();
  });
});
