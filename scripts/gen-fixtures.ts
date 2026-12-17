// npm run gen:fixtures — audio set and hostile-input files (testing.md §5). Nothing copyrighted.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hostileTitles } from '../tests/fixtures/hostile';
import { writePlaylistFixtures } from '../tests/fixtures/playlists';
import { ffmpeg, hasEncoder, hasFfmpeg } from './lib/ffmpeg';
import { writeFallbackSet } from './lib/fallback-set';
import { id3v24 } from './lib/id3';
import { writeSeekSet } from './lib/seek-set';
import { noise, sine, wav } from './lib/wav';

const root = join(import.meta.dirname, '../tests/fixtures/generated');
const audio = join(root, 'audio');
const hostile = join(root, 'hostile');
const playlists = join(root, 'playlists');
rmSync(audio, { recursive: true, force: true });
rmSync(hostile, { recursive: true, force: true });
rmSync(playlists, { recursive: true, force: true });
mkdirSync(audio, { recursive: true });
mkdirSync(hostile, { recursive: true });

// Pure-TS fixtures: always available, even without ffmpeg.
writeFileSync(join(audio, 'tone-440.wav'), wav(sine(440, 2), 44100, 2));
// Crossfades (4.1): a second tone, so each side of the fade is measurable on its own.
writeFileSync(join(audio, 'tone-660.wav'), wav(sine(660, 4), 44100, 2));
// The element → buffer handoff (4.1): 8 s of seeded white noise, which only lines up at one offset.
writeFileSync(join(audio, 'noise-8s.wav'), wav(noise(8), 44100, 2));

const missing: string[] = [];
if (!hasFfmpeg()) {
  console.warn('gen:fixtures: ffmpeg not found; only WAV fixtures were generated');
} else {
  const cover = join(audio, 'cover.png');
  ffmpeg(['-f', 'lavfi', '-i', 'color=c=0xd08a2a:s=600x600:d=1', '-frames:v', '1', cover]);
  // More cover types; the JPEG is not square, so thumbnails must keep its aspect (phase-1 §1.2).
  const pattern = ['-f', 'lavfi', '-i', 'testsrc2=s=800x600:d=1', '-frames:v', '1'];
  ffmpeg([...pattern, join(audio, 'cover.jpg')]);
  ffmpeg([...pattern, join(audio, 'cover.gif')]);
  if (hasEncoder('libwebp')) ffmpeg([...pattern, join(audio, 'cover.webp')]);
  else missing.push('cover.webp');
  // A PNG whose header is fine but whose pixel data stops early: only a decoder can tell.
  writeFileSync(join(hostile, 'truncated-cover.png'), readFileSync(cover).subarray(0, 120));

  const meta = (fmt: string): string[] => [
    '-metadata',
    `title=Sine ${fmt}`,
    '-metadata',
    'artist=Nusic Test Tones',
    '-metadata',
    'album_artist=Nusic Test Tones',
    '-metadata',
    'album=Fixtures',
    '-metadata',
    'track=1/2',
    '-metadata',
    'date=2024',
    '-metadata',
    'genre=Test',
  ];
  const tone = ['-f', 'lavfi', '-i', 'sine=frequency=440:duration=3:sample_rate=44100', '-ac', '2'];
  const art = [
    '-i',
    cover,
    '-map',
    '0:a',
    '-map',
    '1:v',
    '-c:v',
    'copy',
    '-disposition:v',
    'attached_pic',
  ];

  const targets: { file: string; encoder: string; args: string[]; withArt: boolean }[] = [
    {
      file: 'sine-cbr.mp3',
      encoder: 'libmp3lame',
      args: ['-c:a', 'libmp3lame', '-b:a', '128k', '-id3v2_version', '3'],
      withArt: true,
    },
    {
      file: 'sine-vbr-xing.mp3',
      encoder: 'libmp3lame',
      args: ['-c:a', 'libmp3lame', '-q:a', '2'],
      withArt: true,
    },
    {
      file: 'sine-vbr-noxing.mp3',
      encoder: 'libmp3lame',
      args: ['-c:a', 'libmp3lame', '-q:a', '2', '-write_xing', '0'],
      withArt: false,
    },
    { file: 'sine.m4a', encoder: 'aac', args: ['-c:a', 'aac', '-b:a', '128k'], withArt: true },
    {
      file: 'sine.opus',
      encoder: 'libopus',
      args: ['-c:a', 'libopus', '-b:a', '96k'],
      withArt: false,
    },
    {
      file: 'sine.ogg',
      encoder: 'libvorbis',
      args: ['-c:a', 'libvorbis', '-q:a', '4'],
      withArt: false,
    },
    { file: 'sine.flac', encoder: 'flac', args: ['-c:a', 'flac'], withArt: true },
    { file: 'sine.wav', encoder: 'pcm_s16le', args: ['-c:a', 'pcm_s16le'], withArt: false },
  ];
  for (const t of targets) {
    if (!hasEncoder(t.encoder)) {
      missing.push(t.file);
      continue;
    }
    ffmpeg([...tone, ...(t.withArt ? art : []), ...t.args, ...meta(t.file), join(audio, t.file)]);
  }
  if (hasEncoder('libmp3lame')) {
    ffmpeg([
      '-f',
      'lavfi',
      '-i',
      'anoisesrc=duration=3:color=pink:sample_rate=44100:amplitude=0.3',
      '-ac',
      '2',
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      join(audio, 'noise.mp3'),
    ]);
  }

  // Gapless: one continuous 441 Hz sine (100 samples per cycle) split at exactly 3 s.
  const split = (fmtArgs: string[], ext: string): void => {
    const src = [
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=441:duration=6:sample_rate=44100',
      '-ac',
      '2',
    ];
    ffmpeg([
      ...src,
      '-af',
      'atrim=start_sample=0:end_sample=132300',
      ...fmtArgs,
      join(audio, `gapless-1.${ext}`),
    ]);
    ffmpeg([
      ...src,
      '-af',
      'atrim=start_sample=132300:end_sample=264600,asetpts=PTS-STARTPTS',
      ...fmtArgs,
      join(audio, `gapless-2.${ext}`),
    ]);
  };
  split(['-c:a', 'pcm_s16le'], 'wav');
  if (hasEncoder('flac')) split(['-c:a', 'flac'], 'flac');
  if (hasEncoder('libmp3lame')) split(['-c:a', 'libmp3lame', '-q:a', '2'], 'mp3');
  // 4.1's gapless criterion covers these too: AAC with an edit list (ffmpeg's default), Vorbis
  // and Opus (pre-skip). Only files with gapless metadata are expected to join at 0.
  if (hasEncoder('aac')) split(['-c:a', 'aac', '-b:a', '128k'], 'm4a');
  else missing.push('gapless-*.m4a');
  if (hasEncoder('libvorbis')) split(['-c:a', 'libvorbis', '-q:a', '5'], 'ogg');
  else missing.push('gapless-*.ogg');
  if (hasEncoder('libopus')) split(['-c:a', 'libopus', '-b:a', '128k'], 'opus');
  else missing.push('gapless-*.opus');

  // Seek accuracy (ADR-018): the frequency-coded 180 s seek set.
  missing.push(...writeSeekSet(audio));

  // Fallback playback (phase-4 §4.4): formats played from a transcode.
  missing.push(...writeFallbackSet(join(root, 'fallback')));

  // Hostile images: oversized dimensions, corrupt bytes.
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    'color=c=0x202020:s=10240x16:d=1',
    '-frames:v',
    '1',
    join(hostile, 'oversized-cover.png'),
  ]);
}

// Hostile files.
writeFileSync(
  join(hostile, 'corrupt-cover.jpg'),
  Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(4096, 0x41)]),
);
writeFileSync(join(hostile, 'playlist-as-audio.mp3'), '#EXTM3U\n/etc/passwd\nhttp://127.0.0.1/x\n');
writeFileSync(
  join(hostile, 'outside-library.m3u8'),
  '#EXTM3U\n../../../../etc/passwd\n/etc/shadow\nC:\\Windows\\win.ini\nhttps://example.com/a.mp3\n',
);
hostileTitles.forEach((title, i) => {
  // Tag-only MP3 shells; audio frames are irrelevant for path and rendering tests.
  writeFileSync(
    join(hostile, `title-${String(i).padStart(2, '0')}.mp3`),
    Buffer.concat([
      id3v24({ title, artist: title, album: title, albumArtist: title }),
      Buffer.alloc(1024),
    ]),
  );
});

// Playlist files for the import adapters, one per format (phase-3 §3.1).
writePlaylistFixtures(playlists);

if (missing.length) console.warn(`gen:fixtures: encoders missing, skipped: ${missing.join(', ')}`);
console.log(`gen:fixtures: wrote ${audio}, ${hostile} and ${playlists}`);
