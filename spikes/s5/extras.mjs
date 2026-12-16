// Spike S5 side checks, each backing one claim in README.md. Run after seed.mjs (and run.mjs for #2):
//   node extras.mjs
// 1. Fragmented MP4 (moof) tags round-trip.        4. ffmpeg remux as the tagger (the fallback).
// 2. Ogg: a bigger comment header renumbers pages.  5. music-metadata splits ID3v2.3 TPE1 on "/".
// 3. Memory: buffer mode vs path mode on a 144 MB FLAC.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseFile } from 'music-metadata';

const here = import.meta.dirname;
const out = join(here, 'out/extras');
const seeded = join(here, 'out/seeded');
const ff = (...a) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...a], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const md5 = (p) => ff('-i', p, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-');
const tags = (cover = 'cover.png', mime = 'image/png') => ({
  title: 'Extra', artists: ['A', 'B'], album: 'b', albumArtist: 'c', track: 1, trackTotal: 2, disc: 1, discTotal: 1,
  year: 2020, genres: ['g'], cover: { mime, data: readFileSync(join(seeded, cover)) }, source: 's',
});

// 3 runs in a child per mode so RSS is clean.
if (process.argv[2] === '--mem') {
  const W = await import('./writers.mjs');
  const before = process.memoryUsage().rss;
  let peak = before;
  const iv = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 1);
  const t0 = performance.now();
  const write = process.argv[3] === 'buffer' ? W.writeTaglibWasmBuffer : W.writeTaglibWasm;
  await write(process.argv[4], tags('cover.jpg', 'image/jpeg'), { id3v2Version: 'preserve' });
  clearInterval(iv);
  peak = Math.max(peak, process.memoryUsage().rss);
  console.log(`  ${process.argv[3]} mode: ${(performance.now() - t0).toFixed(0)} ms, RSS ${(before / 1e6).toFixed(0)} → peak ${(peak / 1e6).toFixed(0)} MB`);
  process.exit(0);
}

mkdirSync(out, { recursive: true });
const W = await import('./writers.mjs');

console.log('1. Fragmented MP4');
ff('-i', join(seeded, 'sine.m4a'), '-map', '0:a', '-c', 'copy', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', join(out, 'frag.m4a'));
for (const [cand, write] of Object.entries(W.candidates)) {
  if (W.selfAtomic.has(cand)) continue;
  const p = join(out, `frag-${cand}.m4a`);
  copyFileSync(join(out, 'frag.m4a'), p);
  await write(p, tags(), { id3v2Version: 'preserve' });
  const m = (await parseFile(p)).common;
  console.log(`  ${cand}: title=${m.title} artists=${JSON.stringify(m.artists ?? m.artist)} cover=${m.picture?.length ?? 0} audio packets same=${md5(p) === md5(join(out, 'frag.m4a'))}`);
}

console.log('2. Ogg page renumbering after a write that grows the comment header');
function pages(p) {
  const b = readFileSync(p);
  const r = [];
  for (let o = 0; o < b.length; ) {
    const n = b[o + 26];
    let len = 27 + n;
    for (let i = 0; i < n; i++) len += b[o + 27 + i];
    r.push({ granule: b.readBigInt64LE(o + 6), seq: b.readUInt32LE(o + 18), bytes: b.subarray(o, o + len) });
    o += len;
  }
  return r;
}
for (const ext of ['ogg', 'opus']) {
  const src = join(seeded, `sine.${ext}`);
  const p = join(out, `pages.${ext}`);
  copyFileSync(src, p);
  await W.writeTaglibWasm(p, tags('cover.jpg', 'image/jpeg'), { id3v2Version: 'preserve' });
  const a = pages(src).filter((x) => x.granule > 0n);
  const b = pages(p).filter((x) => x.granule > 0n);
  const same = a.length === b.length && a.every((x, i) => Buffer.compare(x.bytes, b[i].bytes) === 0);
  console.log(`  ${ext}: audio pages ${a.length}→${b.length}, first audio page seq ${a[0].seq}→${b[0].seq}, audio page bytes identical=${same}, packets identical=${md5(p) === md5(src)}`);
}

console.log('3. Memory on a 10-minute 24-bit/96 kHz FLAC');
const huge = join(here, 'out/huge.flac');
if (!existsSync(huge)) ff('-f', 'lavfi', '-i', 'anoisesrc=c=pink:r=96000:d=600:a=0.3', '-ac', '2', '-c:a', 'flac', '-sample_fmt', 's32', huge);
console.log(`  file ${(readFileSync(huge).length / 1e6).toFixed(0)} MB`);
for (const mode of ['buffer', 'path']) {
  const p = join(out, `huge-${mode}.flac`);
  copyFileSync(huge, p);
  process.stdout.write(execFileSync(process.execPath, [join(here, 'extras.mjs'), '--mem', mode, p], { env: process.env }));
}

console.log('4. ffmpeg remux as the tagger (fallback): what survives');
for (const f of ['sine.mp3', 'sine.m4a', 'sine.flac', 'sine.ogg', 'sine.opus']) {
  const p = join(out, `ffmpeg-${f}`);
  try {
    ff('-i', join(seeded, f), '-i', join(seeded, 'cover.jpg'), '-map', '0:a', '-map', '1', '-c', 'copy', '-disposition:v:0', 'attached_pic', '-metadata', 'title=FF', '-metadata', 'artist=A;B', p);
  } catch (e) {
    console.log(`  ${f}: FAILED — ${String(e.stderr).split('\n').find((l) => /Unsupported|Could not/.test(l))?.trim()}`);
    continue;
  }
  const mm = await parseFile(p);
  const ids = Object.values(mm.native).flat().map((x) => x.id);
  const raw = readFileSync(p);
  const kept = {
    NUSIC_TEST: ids.some((i) => /NUSIC_TEST/.test(i)),
    ...(f.endsWith('mp3') ? { XNUS: raw.includes('XNUS'), PRIV: ids.includes('PRIV') } : {}),
    ...(f.endsWith('flac') ? { APPLICATION: raw.includes('nusic-app-block') } : {}),
  };
  console.log(`  ${f}: kept ${JSON.stringify(kept)}; artist stored as ${JSON.stringify(mm.common.artists ?? mm.common.artist)}; picture type ${mm.common.picture?.[0]?.type ?? '-'}`);
}

console.log('5. music-metadata reading TPE1 "AC/DC"');
for (const v of [3, 4]) {
  const p = join(out, `acdc-v2${v}.mp3`);
  ff('-i', join(seeded, 'sine.mp3'), '-map', '0:a', '-c', 'copy', '-id3v2_version', String(v), '-metadata', 'artist=AC/DC', p);
  const c = (await parseFile(p)).common;
  console.log(`  ID3v2.${v}: artist=${JSON.stringify(c.artist)} artists=${JSON.stringify(c.artists)}`);
}
