// A song with a waveform worth looking at and chapters (phase-7 §7.3), for its E2E test and
// `npm run shot -- --waveform`: 90 s of generated tones whose loudness rises and falls by section
// on a 120 bpm pulse, as an MP3 with ID3v2 chapter frames. Made with the test ffmpeg (rule 10).
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ffmpegSync } from './fake-tools/install';

export const WAVE_TITLE = 'Tidal Lines';
export const WAVE_SECONDS = 90;
/** Each chapter's start (seconds) and title. */
export const WAVE_CHAPTERS = [
  [0, 'Intro'],
  [15, 'Verse'],
  [42, 'Breakdown'],
  [54, 'Chorus'],
  [78, 'Outro'],
] as const;

/** Section loudness, by time: quiet intro, verse, a dip, a loud chorus, then a fade. */
const LEVEL =
  'if(lt(t,15),0.15+0.02*t,if(lt(t,42),0.6,if(lt(t,54),0.22,if(lt(t,78),0.95,0.95*(90-t)/12))))';
/** A beat every half second that decays, over a floor so the song never goes silent. */
const PULSE = '(0.55+0.45*exp(-6*mod(t,0.5)))';

/** Writes `<dir>/Tidal/Tidal Lines.mp3`; returns its path. */
export function waveformSong(dir: string): string {
  const work = mkdtempSync(join(tmpdir(), 'nusic-wave-fixture-'));
  const meta = join(work, 'chapters.txt');
  writeFileSync(
    meta,
    [
      ';FFMETADATA1',
      ...WAVE_CHAPTERS.flatMap(([start, title], i) => [
        '[CHAPTER]',
        'TIMEBASE=1/1000',
        `START=${String(start * 1000)}`,
        `END=${String((WAVE_CHAPTERS[i + 1]?.[0] ?? WAVE_SECONDS) * 1000)}`,
        `title=${title}`,
      ]),
    ].join('\n'),
  );
  mkdirSync(join(dir, 'Tidal'), { recursive: true });
  const out = join(dir, 'Tidal', `${WAVE_TITLE}.mp3`);
  const tone = `(0.6*sin(2*PI*220*t)+0.3*sin(2*PI*330*t)+0.1*sin(2*PI*440*t))`;
  ffmpegSync([
    ...['-v', 'error', '-y', '-f', 'lavfi'],
    ...['-i', `aevalsrc='${LEVEL}*${PULSE}*${tone}':s=44100:d=${String(WAVE_SECONDS)}`],
    ...['-i', meta, '-map', '0:a', '-map_metadata', '1', '-map_chapters', '1'],
    ...['-metadata', `title=${WAVE_TITLE}`, '-metadata', 'artist=Nusic Test Tones'],
    ...['-metadata', 'album=Tidal', '-ac', '2', '-c:a', 'libmp3lame', '-q:a', '4'],
    ...['-id3v2_version', '3', out],
  ]);
  return out;
}
