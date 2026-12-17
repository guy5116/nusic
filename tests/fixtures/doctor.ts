// A library with one of each problem the Library Doctor finds (phase-4 §4.8), for its E2E test and
// `npm run shot -- doctor --doctor`. Made from generated tones and noise (rule 10); needs the test
// ffmpeg. The missing file is made by deleting GONE once the folder is scanned.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { id3v24 } from '../../scripts/lib/id3';
import { sine, wav } from '../../scripts/lib/wav';
import { ffmpegSync } from './fake-tools/install';

const audio = join(import.meta.dirname, 'generated/audio');

/** The file the caller deletes after the first scan. */
export const GONE = 'Gone/Paper Lantern.flac';

const ffmpeg = (args: string[]): void => {
  ffmpegSync(['-v', 'error', '-y', ...args]);
};
const meta = (tags: Record<string, string>): string[] =>
  Object.entries(tags).flatMap(([k, v]) => ['-metadata', `${k}=${v}`]);
const tone = (hz: number, s: number): string[] => [
  '-f',
  'lavfi',
  '-i',
  `sine=frequency=${String(hz)}:duration=${String(s)}:sample_rate=44100`,
];

/** The MPEG frames of a generated MP3, past its ID3v2 tag. */
function mp3Frames(file: string): Buffer {
  const b = readFileSync(join(audio, file));
  if (b.toString('latin1', 0, 3) !== 'ID3') return b;
  const n = (i: number): number => b[i] ?? 0;
  return b.subarray(10 + ((n(6) << 21) | (n(7) << 14) | (n(8) << 7) | n(9)));
}

export function doctorLibrary(dir: string): void {
  const work = mkdtempSync(join(tmpdir(), 'nusic-doctor-fixture-'));
  for (const d of ['Kite Club', 'Copies', 'Seek', 'Night Drive', 'Untagged', 'Hot', 'Fake', 'Gone'])
    mkdirSync(join(dir, d), { recursive: true });
  const cover = (px: number, color: string): string => {
    const out = join(work, `cover-${String(px)}.png`);
    const size = `${String(px)}x${String(px)}`;
    ffmpeg(['-f', 'lavfi', '-i', `color=c=${color}:s=${size}:d=1`, '-frames:v', '1', out]);
    return out;
  };
  const flacWithArt = (
    out: string,
    hz: number,
    png: string,
    tags: Record<string, string>,
  ): void => {
    ffmpeg([
      ...tone(hz, 8),
      '-i',
      png,
      ...['-map', '0:a', '-map', '1:v', '-c:v', 'copy', '-disposition:v', 'attached_pic'],
      ...['-ac', '2', '-c:a', 'flac', ...meta(tags), join(dir, out)],
    ]);
  };
  const kite = { artist: 'Kite Club', album_artist: 'Kite Club', album: 'Harbor Lights' };

  // Exact duplicates: the same FLAC in two folders. The album's first song has a 240 px cover
  // and its second a 640 px one: the art fix.
  flacWithArt('Kite Club/01 - Harbor Lights.flac', 392, cover(240, '0xd08a2a'), {
    ...kite,
    title: 'Harbor Lights',
    track: '1',
  });
  copyFileSync(
    join(dir, 'Kite Club/01 - Harbor Lights.flac'),
    join(dir, 'Copies/Harbor Lights.flac'),
  );
  flacWithArt('Kite Club/02 - Low Tide.flac', 440, cover(640, '0x2a6fd0'), {
    ...kite,
    title: 'Low Tide',
    track: '2',
  });
  // An MP3 without a seek header.
  copyFileSync(join(audio, 'seek-vbr-noxing.mp3'), join(dir, 'Seek/Long Drive.mp3'));
  // One album, two album artists: split. The same song twice in other qualities: likely duplicates.
  const night = { album: 'Night Drive', artist: 'Velvet Orbit', title: 'Neon' };
  writeFileSync(
    join(dir, 'Night Drive/01 - Neon.mp3'),
    Buffer.concat([
      id3v24({ ...night, albumArtist: 'Velvet Orbit', track: '1' }),
      mp3Frames('sine-cbr.mp3'),
    ]),
  );
  writeFileSync(
    join(dir, 'Night Drive/02 - Neon (VBR).mp3'),
    Buffer.concat([
      id3v24({ ...night, albumArtist: 'Velvet Orbit & Friends', track: '2' }),
      mp3Frames('sine-vbr-xing.mp3'),
    ]),
  );
  // No tags at all; its name says who and what.
  ffmpeg([
    ...tone(330, 4),
    ...['-map_metadata', '-1', '-ac', '2', '-c:a', 'flac'],
    join(dir, 'Untagged/Low Tide - Paper Boats.flac'),
  ]);
  // A WAV, which takes no tags.
  writeFileSync(
    join(dir, 'Untagged/Harbor Lights - Field Notes.wav'),
    wav(sine(330, 2, 44_100, 2, 0.2), 44_100, 2),
  );
  // Clipped: a tone 24 dB too loud.
  ffmpeg([
    ...tone(220, 10),
    ...['-af', 'volume=24dB', '-ac', '2', '-c:a', 'flac', '-sample_fmt', 's16'],
    ...meta({ title: 'Too Loud', artist: 'Hot Wire', album: 'Red Line' }),
    join(dir, 'Hot/Too Loud.flac'),
  ]);
  // A FLAC made from a 128 kbps MP3: nothing above 16 kHz.
  const lossy = join(work, 'lossy.mp3');
  ffmpeg(
    ['-f', 'lavfi', '-i', 'anoisesrc=c=pink:r=44100:a=0.3:d=10:s=3', '-ac', '2'].concat([
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      lossy,
    ]),
  );
  ffmpeg([
    ...['-i', lossy, '-c:a', 'flac'],
    ...meta({ title: 'Static', artist: 'Fake Lossless', album: 'Upscaled' }),
    join(dir, 'Fake/Static.flac'),
  ]);
  // Deleted after the first scan.
  copyFileSync(join(audio, 'sine.flac'), join(dir, GONE));
}
