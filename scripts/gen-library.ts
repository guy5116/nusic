// npm run gen:library -- --tracks N [--out dir]
// N tiny tagged MP3s with realistic variety (testing.md §5). Tags are written by a minimal
// ID3v2.4 writer so 50,000 files take seconds, not hours of ffmpeg spawns. What goes into the
// files is planned by lib/library-plan.ts.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { ffmpeg } from './lib/ffmpeg';
import { id3v24 } from './lib/id3';
import { BODY_COUNT, planLibrary } from './lib/library-plan';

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

// Base audio: a few short silent MP3 bodies of different lengths, generated once.
const tmp = join(out, '.base');
rmSync(out, { recursive: true, force: true });
mkdirSync(tmp, { recursive: true });
const bases = Array.from({ length: BODY_COUNT }, (_, i) => {
  const f = join(tmp, `${String(i + 1)}.mp3`);
  ffmpeg([
    '-f',
    'lavfi',
    '-i',
    `anullsrc=r=22050:cl=mono`,
    '-t',
    String(i + 1),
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

const albums = planLibrary(count, Number(values.seed));
albums.forEach((album, a) => {
  const dir = join(out, album.dir);
  mkdirSync(dir, { recursive: true });
  const coverBytes = covers[(a + 1) % covers.length] as Buffer;
  // Every third album with art keeps it in a folder image instead of the tags.
  const folderCover = album.withCover && (a + 1) % 3 === 0;
  if (folderCover) writeFileSync(join(dir, 'cover.png'), coverBytes);
  album.tracks.forEach(({ file, tags, body }, i) => {
    const art =
      album.withCover && !folderCover && i === 0
        ? { cover: { mime: 'image/png', data: coverBytes } }
        : {};
    writeFileSync(
      join(dir, file),
      Buffer.concat([id3v24({ ...tags, ...art }), bases[body] as Buffer]),
    );
  });
});
rmSync(tmp, { recursive: true, force: true });
console.log(`gen:library: ${String(count)} tracks in ${String(albums.length)} albums → ${out}`);
