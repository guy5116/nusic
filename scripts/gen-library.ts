// npm run gen:library -- --tracks N [--out dir]
// N tiny tagged MP3s with realistic variety (testing.md §5). Tags are written by a minimal
// ID3v2.4 writer so 50,000 files take seconds, not hours of ffmpeg spawns.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ffmpeg } from './lib/ffmpeg';
import { id3v24, type Id3Tags } from './lib/id3';

const { values } = parseArgs({
  options: {
    tracks: { type: 'string', default: '2000' },
    out: { type: 'string' },
    seed: { type: 'string', default: '1' },
  },
});
const count = Number(values.tracks);
if (!Number.isInteger(count) || count < 1) throw new Error('--tracks must be a positive integer');
const out = values.out ?? join(import.meta.dirname, `../tests/fixtures/generated/library-${count}`);

// Deterministic PRNG (mulberry32) so runs are reproducible.
let seed = Number(values.seed) >>> 0;
const rand = (): number => {
  seed = (seed + 0x6d2b79f5) >>> 0;
  let t = seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)] as T;

const words = [
  'Neon',
  'Velvet',
  'Midnight',
  'Paper',
  'Golden',
  'Static',
  'Ocean',
  'Glass',
  'Ember',
  'Hollow',
  'Signal',
  'Northern',
  'Quiet',
  'Electric',
  'Silver',
  'Wild',
  'Distant',
  'Fading',
  'Lucid',
  'Copper',
];
const nouns = [
  'Hearts',
  'Lights',
  'Rivers',
  'Dreams',
  'Machines',
  'Gardens',
  'Echoes',
  'Skies',
  'Streets',
  'Ghosts',
  'Waves',
  'Mirrors',
  'Fires',
  'Stars',
  'Roads',
];
const intl = [
  '東京の夜',
  '夜明けのうた',
  '사랑의 노래',
  '星空',
  'Звёздная ночь',
  'Белые ночи',
  'ليالي القاهرة',
  'قمر',
  'Café Société',
  'Über den Wolken',
  'Niño del Mar',
];
const genres = [
  'Rock',
  'Electronic',
  'Jazz',
  'Hip-Hop',
  'Ambient',
  'Pop',
  'Classical',
  'Folk',
  'Metal',
  'Soul',
  'J-Pop',
  'K-Pop',
];
const phrase = (): string => (rand() < 0.08 ? pick(intl) : `${pick(words)} ${pick(nouns)}`);

const artistCount = Math.max(5, Math.round(count / 40));
const artists = Array.from(
  { length: artistCount },
  (_, i) =>
    (i % 17 === 3 ? pick(intl) : `The ${pick(words)} ${pick(nouns)}`) +
    (i % 5 === 0 ? '' : ` ${i}`),
);

// Base audio: a few short silent MP3 bodies of different lengths, generated once.
const tmp = join(out, '.base');
rmSync(out, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const bases = [1, 2, 3, 4].map((sec) => {
  const f = join(tmp, `${sec}.mp3`);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=22050:cl=mono`,
    '-t',
    String(sec),
    '-c:a',
    'libmp3lame',
    '-b:a',
    '16k',
    '-id3v2_version',
    '0',
    '-write_id3v1',
    '0',
    f,
  ]);
  return readFileSync(f);
});
// Eight gradient covers, so albums look different in screenshots.
const palette = ['3a6ea5', 'd08a2a', '7a2e4d', '2e6b5e', 'c4553a', '4b3f8c', 'a8a23a', '1f4f7a'];
const covers = palette.map((c0, i) => {
  const f = join(tmp, `cover-${String(i)}.png`);
  const c1 = palette[(i + 3) % palette.length] ?? c0;
  const src = `gradients=s=300x300:c0=0x${c0}:c1=0x${c1}:x0=0:y0=0:x1=300:y1=300:nb_colors=2:d=1`;
  ffmpeg(['-f', 'lavfi', '-i', src, '-frames:v', '1', f]);
  return readFileSync(f);
});

let written = 0;
let albumNo = 0;
while (written < count) {
  albumNo++;
  const isCompilation = rand() < 0.06;
  const albumArtist = isCompilation ? 'Various Artists' : pick(artists);
  const album = rand() < 0.03 ? '' : `${phrase()}${rand() < 0.1 ? ' (Deluxe Edition)' : ''}`;
  const discs = rand() < 0.08 ? 2 : 1;
  const perDisc = 6 + Math.floor(rand() * 10);
  const year = String(1965 + Math.floor(rand() * 60));
  const genre = pick(genres);
  const withCover = rand() < 0.7;
  const coverBytes = covers[albumNo % covers.length] as Buffer;
  // Every third album with art keeps it in a folder image instead of the tags.
  const folderCover = withCover && albumNo % 3 === 0;
  const dir = join(out, `album-${String(albumNo).padStart(5, '0')}`);
  mkdirSync(dir, { recursive: true });
  if (folderCover) writeFileSync(join(dir, 'cover.png'), coverBytes);
  for (let d = 1; d <= discs && written < count; d++) {
    for (let t = 1; t <= perDisc && written < count; t++) {
      const trackArtist = isCompilation ? pick(artists) : albumArtist;
      const feat = rand() < 0.1 ? ` feat. ${pick(artists)}` : '';
      const missingTags = rand() < 0.02;
      const title = rand() < 0.03 ? 'Intro' : phrase(); // duplicate titles across albums
      const tags: Id3Tags = missingTags
        ? {}
        : {
            title,
            artist: trackArtist + feat,
            album,
            albumArtist: isCompilation || rand() < 0.5 ? albumArtist : '',
            track: `${t}/${perDisc}`,
            disc: `${d}/${discs}`,
            year,
            genre,
            compilation: isCompilation,
            ...(withCover && !folderCover && t === 1 && d === 1
              ? { cover: { mime: 'image/png', data: coverBytes } }
              : {}),
          };
      const body = bases[Math.floor(rand() * bases.length)] as Buffer;
      writeFileSync(
        join(dir, `${d}-${String(t).padStart(2, '0')}.mp3`),
        Buffer.concat([id3v24(tags), body]),
      );
      written++;
    }
  }
}
rmSync(tmp, { recursive: true, force: true });
console.log(`gen:library: ${written} tracks in ${albumNo} albums → ${out}`);
