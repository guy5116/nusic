// Spike S5 harness. Run seed.mjs first. Then:
//   node run.mjs                                   # Node 26
//   node ../../scripts/electron-node.mjs run.mjs   # Electron 45's Node (what the utility process runs)
// Writes out/results-<runtime>.json and prints Markdown tables.
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  accessSync, closeSync, constants, copyFileSync, fsyncSync, mkdirSync, openSync, readFileSync, readdirSync,
  realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseFile } from 'music-metadata';
import * as W from './writers.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const seeded = join(here, 'out/seeded');
const runtime = process.versions.electron ? `electron-${process.versions.electron}` : `node-${process.versions.node}`;
const work = join(here, 'out', runtime);

// --- atomic write: reflink/copy to a temp sibling, edit it, fsync, rename over -------------------
// This is the shape ADR-009 proposes for the app (path mode).
export async function atomicWrite(target, edit, { reflink = true } = {}) {
  const path = realpathSync(target); // never replace a symlink with a regular file
  accessSync(path, constants.W_OK); // rename would bypass a read-only file's mode: refuse instead
  // Same folder (so rename is atomic); keep the extension (node-taglib-sharp picks the format from it).
  const tmp = join(dirname(path), `.nusic-tmp-${randomUUID()}-${basename(path)}`);
  try {
    // copyFile keeps the mode; FICLONE reflinks on btrfs/XFS/APFS and falls back to a copy elsewhere.
    if (reflink) copyFileSync(path, tmp, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    else writeFileSync(tmp, readFileSync(path), { flag: 'wx' }); // forces a real data copy (ext4/NTFS cost)
    await edit(tmp);
    const fd = openSync(tmp, 'r+');
    try {
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, path); // ponytail: Windows needs a short retry on EPERM/EBUSY (file open elsewhere)
    if (process.platform !== 'win32') {
      const dfd = openSync(dirname(path), 'r');
      try {
        fsyncSync(dfd);
      } finally {
        closeSync(dfd);
      }
    }
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

// Writes through a candidate: atomic (default) or straight over the file (fault-injection control).
async function doWrite(cand, path, tags, opts, { inPlace = false, reflink = true } = {}) {
  const write = W.candidates[cand];
  if (W.selfAtomic.has(cand)) return write(path, tags, { ...opts, atomic: !inPlace });
  if (inPlace) return write(path, tags, opts);
  return atomicWrite(path, (p) => write(p, tags, opts), { reflink });
}

// --- fault-injection child --------------------------------------------------------------------
if (process.argv[2] === '--child') {
  const [, , , cand, file, mode] = process.argv;
  const tags = makeTags(readFileSync(join(seeded, 'cover.jpg')), 'image/jpeg');
  process.stdout.write('ready\n');
  for (let i = 0; ; i++) {
    const t = { ...tags, title: i % 2 ? 'Kill B' : 'Kill A' };
    await doWrite(cand, file, t, { id3v2Version: 'preserve' }, { inPlace: mode === 'inplace' });
    if (i % 2 === 0) {
      // Alternate cover size so every write changes the tag size past the padding.
      tags.cover = { mime: 'image/png', data: readFileSync(join(seeded, 'cover.png')) };
    } else tags.cover = { mime: 'image/jpeg', data: readFileSync(join(seeded, 'cover.jpg')) };
  }
}

function makeTags(coverData, mime) {
  return {
    title: 'Round Trip — ü 日本 ✓',
    artists: ['Artist One', 'Artist Two'],
    album: 'Spike Album',
    albumArtist: 'Album Artist',
    track: 3, trackTotal: 12, disc: 1, discTotal: 2,
    year: 2021,
    genres: ['Electronic', 'Ambient'],
    cover: { mime, data: new Uint8Array(coverData) },
    source: 'https://music.youtube.com/watch?v=dQw4w9WgXcQ',
  };
}

// --- inspection helpers ----------------------------------------------------------------------
const ff = (args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file,pipe', ...args], { stdio: ['ignore', 'pipe', 'pipe'] }).toString().trim();
const md5Decoded = (p) => ff(['-i', p, '-map', '0:a', '-f', 'md5', '-']);
const md5Packets = (p) => ff(['-i', p, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-']);
function decodeErrors(p) {
  try {
    const r = execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', p, '-map', '0:a', '-f', 'null', '-'], { stdio: ['ignore', 'pipe', 'pipe'] });
    return r.toString().trim();
  } catch (e) {
    return String(e.stderr || e.message).trim() || 'exit≠0';
  }
}
function ffprobe(p) {
  const j = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format_tags:stream_tags:stream=codec_type,codec_name:stream_disposition=attached_pic', '-of', 'json', p]).toString());
  const tags = {};
  for (const src of [j.format?.tags, ...(j.streams ?? []).map((s) => s.tags)]) for (const [k, v] of Object.entries(src ?? {})) tags[k.toLowerCase()] ??= v;
  const pic = (j.streams ?? []).find((s) => s.codec_type === 'video');
  return { tags, pic: pic ? pic.codec_name : null };
}
const unsyncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
function decodeText(body) {
  const enc = body[0];
  const raw = body.subarray(1);
  const s = enc === 0 ? raw.toString('latin1') : enc === 3 ? raw.toString('utf8') : enc === 1 ? new TextDecoder('utf-16').decode(raw) : new TextDecoder('utf-16be').decode(raw);
  return { enc: ['latin1', 'utf16-bom', 'utf16be', 'utf8'][enc], text: s.replace(/\0+$/, '').replace(/\0/g, '␀') };
}
function id3Info(p) {
  const b = readFileSync(p);
  const info = { version: null, frames: [], padding: 0, v1: b.toString('latin1', b.length - 128, b.length - 125) === 'TAG', ape: b.subarray(-4096).includes('APETAGEX') };
  if (b.toString('latin1', 0, 3) !== 'ID3') return info;
  const ver = b[3];
  const end = 10 + unsyncsafe(b, 6);
  let o = 10;
  if (b[5] & 0x40) o += ver === 4 ? unsyncsafe(b, 10) : b.readUInt32BE(10) + 4;
  info.version = `2.${ver}`;
  info.unsync = !!(b[5] & 0x80);
  while (o + 10 <= end && b[o] !== 0) {
    const id = b.toString('latin1', o, o + 4);
    const sz = ver === 4 ? unsyncsafe(b, o + 4) : b.readUInt32BE(o + 4);
    info.frames.push({ id, body: b.subarray(o + 10, o + 10 + sz) });
    o += 10 + sz;
  }
  info.padding = end - o;
  return info;
}
const flacBlocks = (p) => [...execFileSync('metaflac', ['--list', '--block-type=STREAMINFO,PADDING,APPLICATION,SEEKTABLE,VORBIS_COMMENT,CUESHEET', p], { maxBuffer: 64e6 }).toString().matchAll(/type: \d+ \((\w+)\)/g)].map((m) => m[1]);
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);

async function verify(c, file, tags, base) {
  const r = { checks: {}, notes: {} };
  const ok = (k, pass, detail) => (r.checks[k] = pass ? 'pass' : `FAIL ${detail ?? ''}`.trim());
  let mm;
  try {
    mm = await parseFile(file, { duration: false });
  } catch (e) {
    ok('parse', false, e.message);
    return r;
  }
  const m = mm.common;
  ok('title', m.title === tags.title, m.title);
  ok('artists', eq(m.artists, tags.artists), JSON.stringify(m.artists ?? m.artist));
  ok('album', m.album === tags.album);
  ok('albumArtist', m.albumArtist === tags.albumArtist, m.albumArtist);
  ok('track n/N', m.trackNumber === tags.track && m.trackTotal === tags.trackTotal, `${m.trackNumber}/${m.trackTotal}`);
  ok('disc n/N', m.discNumber === tags.disc && m.discTotal === tags.discTotal, `${m.discNumber}/${m.discTotal}`);
  ok('year', m.year === tags.year, m.year);
  ok('genres', eq(m.genres, tags.genres), JSON.stringify(m.genres));
  // Custom fields as each format stores them: TXXX:K, ----:com.apple.iTunes:K, Vorbis K.
  const custom = {};
  for (const x of Object.values(mm.native).flat()) {
    const k = String(x.id).replace(/^TXXX:|^----:com\.apple\.iTunes:/, '');
    if (/^NUSIC_/.test(k)) custom[k] = x.value;
  }
  ok('NUSIC_SOURCE', custom.NUSIC_SOURCE === tags.source, custom.NUSIC_SOURCE);
  const pics = m.picture ?? [];
  const pic = pics[0];
  ok('cover', pics.length === 1 && pic && Buffer.compare(Buffer.from(pic.data), Buffer.from(tags.cover.data)) === 0 && pic.format === tags.cover.mime,
    `${pics.length} pics ${pic?.format} ${pic?.data.length}b`);
  if (c.format !== 'm4a') ok('cover type', pic?.type === 'Cover (front)', pic?.type); // MP4 covr has no picture type
  // Seeded data Nusic doesn't write must survive.
  ok('kept NUSIC_TEST', custom.NUSIC_TEST === 'keep-me', JSON.stringify(custom.NUSIC_TEST));
  if (c.format === 'mp3') {
    const id3 = id3Info(file);
    const ids = id3.frames.map((f) => f.id);
    ok('kept PRIV', ids.includes('PRIV'));
    ok('kept XNUS (unknown frame)', ids.includes('XNUS'));
    if (c.file === 'sine.mp3') ok('kept TMOO (v2.4-only)', ids.includes('TMOO'));
    const tpe1 = id3.frames.filter((f) => f.id === 'TPE1').map((f) => decodeText(f.body));
    r.notes.id3 = `v${id3.version}${id3.v1 ? '+v1' : ''}${id3.ape ? '+APE' : ''} pad=${id3.padding}`;
    r.notes.artistOnDisk = tpe1.map((x) => `TPE1[${x.enc}] "${x.text}"`).join(', ');
    r.notes.dateFrames = ids.filter((i) => /^T(DRC|YER|DAT|ORY|DOR)$/.test(i)).join(',');
  } else {
    const native = Object.values(mm.native).flat();
    const art = native.filter((x) => /^(ARTIST|©ART|ARTISTS)$/i.test(x.id) || x.id.endsWith(':ARTISTS'));
    r.notes.artistOnDisk = art.map((x) => `${x.id}="${x.value}"`).join(', ');
  }
  if (c.format === 'flac') {
    const blocks = flacBlocks(file);
    ok('kept APPLICATION block', blocks.includes('APPLICATION'), blocks.join(','));
    r.notes.flacBlocks = blocks.join(',');
  }
  r.notes.tagTypes = mm.format.tagTypes.join(',');
  // Audio must be untouched.
  ok('audio packets md5', md5Packets(file) === base.packets);
  ok('decoded audio md5', md5Decoded(file) === base.decoded);
  const errs = decodeErrors(file);
  ok('decodes cleanly', errs === '', errs.slice(0, 120));
  const fp = ffprobe(file);
  ok('ffprobe sees title/album/track', fp.tags.title === tags.title && fp.tags.album === tags.album && /^3(\/12)?$/.test(fp.tags.track ?? ''), JSON.stringify([fp.tags.title, fp.tags.track]));
  r.notes.ffprobeArtist = fp.tags.artist;
  r.notes.ffprobePic = fp.pic;
  r.notes.sizeDelta = statSync(file).size - statSync(join(seeded, c.file)).size;
  return r;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// --- matrix ------------------------------------------------------------------------------------
const cases = [
  { name: 'MP3 (v2.4 file) → v2.4', file: 'sine.mp3', format: 'mp3', id3: 4 },
  { name: 'MP3 (v2.4 file) → forced v2.3', file: 'sine.mp3', format: 'mp3', id3: 3 },
  { name: 'MP3 (v2.3 file) → preserve', file: 'sine-v23.mp3', format: 'mp3', id3: 'preserve' },
  { name: 'M4A (moov after mdat)', file: 'sine.m4a', format: 'm4a', id3: 'preserve' },
  { name: 'M4A (faststart)', file: 'sine-faststart.m4a', format: 'm4a', id3: 'preserve' },
  { name: 'FLAC', file: 'sine.flac', format: 'flac', id3: 'preserve' },
  { name: 'Ogg Vorbis', file: 'sine.ogg', format: 'ogg', id3: 'preserve' },
  { name: 'Opus', file: 'sine.opus', format: 'opus', id3: 'preserve' },
];
const covers = {
  jpeg: makeTags(readFileSync(join(seeded, 'cover.jpg')), 'image/jpeg'),
  png: makeTags(readFileSync(join(seeded, 'cover.png')), 'image/png'),
};
const N = Number(process.env.S5_ITER ?? 10);

rmSync(work, { recursive: true, force: true });
mkdirSync(work, { recursive: true });
const results = {
  runtime, node: process.versions.node, taglibWasm: W.wasmVersion, wasmInitMs: +W.wasmInitMs.toFixed(1), sharpLoadMs: +W.sharpLoadMs.toFixed(1),
  roundTrip: [], timing: [], big: [], fault: [],
};
const base = {};
for (const c of cases) base[c.file] ??= { decoded: md5Decoded(join(seeded, c.file)), packets: md5Packets(join(seeded, c.file)) };

for (const [cand, write] of Object.entries(W.candidates)) {
  for (const c of cases) {
    for (const [coverName, tags] of Object.entries(covers)) {
      const file = join(work, `${cand}-${coverName}-${c.name.replace(/\W+/g, '_')}.${c.format}`);
      copyFileSync(join(seeded, c.file), file);
      let error;
      try {
        await doWrite(cand, file, tags, { id3v2Version: c.id3 });
      } catch (e) {
        error = e.message;
      }
      const v = error ? { checks: { write: `FAIL ${error}` }, notes: {} } : await verify(c, file, tags, base[c.file]);
      results.roundTrip.push({ cand, case: c.name, cover: coverName, ...v });
    }
    // Timing: first write (fresh seeded copy, 463 KB JPEG past the padding) and rewrite (steady state).
    const tags = covers.jpeg;
    const first = [], firstLib = [], again = [], againLib = [];
    const file = join(work, `t-${cand}.${c.format}`);
    for (let i = 0; i < N; i++) {
      copyFileSync(join(seeded, c.file), file);
      // lib = library open+set+save only; buffer mode does its own I/O, so lib = total there.
      const self = W.selfAtomic.has(cand);
      let lib = 0;
      const timed = (p, tg) => async (q) => { const s = performance.now(); await write(q, tg, { id3v2Version: c.id3 }); lib = performance.now() - s; };
      let t0 = performance.now();
      if (self) await write(file, tags, { id3v2Version: c.id3 }); else await atomicWrite(file, timed(file, tags));
      first.push(performance.now() - t0); firstLib.push(self ? first.at(-1) : lib);
      t0 = performance.now();
      const t2 = { ...tags, title: `Again ${i}` };
      if (self) await write(file, t2, { id3v2Version: c.id3 }); else await atomicWrite(file, timed(file, t2));
      again.push(performance.now() - t0); againLib.push(self ? again.at(-1) : lib);
    }
    results.timing.push({ cand, case: c.name, firstMs: median(first), firstLibMs: median(firstLib), rewriteMs: median(again), rewriteLibMs: median(againLib) });
  }
  // Big files: 4 min of noise at real bitrates, atomic with reflink vs forced copy vs in place.
  for (const fmt of ['mp3', 'm4a', 'flac', 'ogg', 'opus']) {
    const src = join(seeded, `big.${fmt}`);
    const file = join(work, `big-${cand}.${fmt}`);
    const t = { reflink: [], copy: [], inPlace: [] };
    for (let i = 0; i < Math.max(3, Math.floor(N / 2)); i++) {
      for (const mode of Object.keys(t)) {
        copyFileSync(src, file);
        const t0 = performance.now();
        await doWrite(cand, file, covers.jpeg, { id3v2Version: 'preserve' }, { inPlace: mode === 'inPlace', reflink: mode === 'reflink' });
        t[mode].push(performance.now() - t0);
      }
    }
    const bv = await verify({ format: fmt, file: `big.${fmt}` }, file, covers.jpeg, { decoded: md5Decoded(src), packets: md5Packets(src) });
    const failed = Object.entries(bv.checks).filter(([, v]) => v !== 'pass').map(([k]) => k);
    results.big.push({ cand, fmt, sizeMB: +(statSync(src).size / 1e6).toFixed(1), reflinkMs: median(t.reflink), copyMs: median(t.copy), inPlaceMs: median(t.inPlace), failed });
  }
}

// --- fault injection: SIGKILL a child mid-write, then check the file -----------------------------
const TRIALS = Number(process.env.S5_TRIALS ?? 25);
for (const cand of Object.keys(W.candidates)) {
  for (const mode of ['atomic', 'inplace']) {
    const dir = join(work, `fault-${cand}-${mode}`);
    mkdirSync(dir, { recursive: true });
    const src = join(seeded, 'big.mp3');
    const basePk = md5Packets(src);
    let intact = 0, corrupt = 0, leftovers = 0;
    const details = [];
    for (let i = 0; i < TRIALS; i++) {
      const file = join(dir, 'big.mp3');
      copyFileSync(src, file);
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--child', cand, file, mode], { stdio: ['ignore', 'pipe', 'inherit'], env: process.env });
      await new Promise((res) => child.stdout.once('data', res));
      await new Promise((res) => setTimeout(res, 20 + Math.random() * 400));
      child.kill('SIGKILL');
      await new Promise((res) => child.once('exit', res));
      let good = false;
      try {
        const mm = await parseFile(file, { duration: false });
        const pk = md5Packets(file) === basePk;
        const de = decodeErrors(file);
        const title = ['Big', 'Kill A', 'Kill B'].includes(mm.common.title);
        good = pk && de === '' && title;
        if (!good) details.push(`${pk ? '' : 'audio packets changed '}${de ? 'decode errors ' : ''}${title ? '' : `title=${mm.common.title}`}`.trim());
      } catch (e) {
        details.push(e.message.slice(0, 60));
      }
      good ? intact++ : corrupt++;
      for (const f of readdirSync(dir)) if (f.startsWith('.nusic-tmp-')) { leftovers++; unlinkSync(join(dir, f)); }
    }
    results.fault.push({ cand, mode, trials: TRIALS, intact, corrupt, tempLeftovers: leftovers, sample: details.slice(0, 3) });
  }
}

writeFileSync(join(here, 'out', `results-${runtime}.json`), JSON.stringify(results, null, 2));

// --- report ------------------------------------------------------------------------------------
console.log(`\n## ${runtime} — taglib-wasm ${results.taglibWasm}; wasm init ${results.wasmInitMs} ms; node-taglib-sharp load ${results.sharpLoadMs} ms\n`);
const checkNames = [...new Set(results.roundTrip.flatMap((r) => Object.keys(r.checks)))];
console.log('### Round trip (failures only; everything else passed)\n');
for (const r of results.roundTrip) {
  const fails = Object.entries(r.checks).filter(([, v]) => v !== 'pass');
  console.log(`- ${r.cand} · ${r.case} · ${r.cover}: ${fails.length ? fails.map(([k, v]) => `**${k}** ${v}`).join('; ') : `all ${Object.keys(r.checks).length} checks pass`}`);
}
console.log(`\nChecks: ${checkNames.join(', ')}\n`);
console.log('### On-disk representation (JPEG run)\n\n| Candidate | Case | Artists on disk | ffprobe artist | ID3 | Size Δ |\n|---|---|---|---|---|---|');
for (const r of results.roundTrip.filter((x) => x.cover === 'jpeg')) {
  console.log(`| ${r.cand} | ${r.case} | ${r.notes.artistOnDisk ?? ''} | ${r.notes.ffprobeArtist ?? ''} | ${r.notes.id3 ?? r.notes.flacBlocks ?? r.notes.tagTypes ?? ''} ${r.notes.dateFrames ? `(${r.notes.dateFrames})` : ''} | ${r.notes.sizeDelta} |`);
}
console.log('\n### Write time, small fixtures (median ms, atomic incl. reflink copy + fsync + rename; lib = library open+set+save)\n\n| Candidate | Case | First write | (lib) | Rewrite | (lib) |\n|---|---|---|---|---|---|');
for (const t of results.timing) console.log(`| ${t.cand} | ${t.case} | ${t.firstMs.toFixed(1)} | ${t.firstLibMs.toFixed(1)} | ${t.rewriteMs.toFixed(1)} | ${t.rewriteLibMs.toFixed(1)} |`);
console.log('\n### Write time, 4-minute files (median ms, first write with 463 KB cover)\n\n| Candidate | Format | MB | Atomic (reflink) | Atomic (full copy) | In place | Failed checks |\n|---|---|---|---|---|---|---|');
for (const b of results.big) console.log(`| ${b.cand} | ${b.fmt} | ${b.sizeMB} | ${b.reflinkMs.toFixed(0)} | ${b.copyMs.toFixed(0)} | ${b.inPlaceMs.toFixed(0)} | ${b.failed.join(', ') || '—'} |`);
console.log('\n### Fault injection (SIGKILL during repeated writes of a 9.6 MB MP3)\n\n| Candidate | Mode | Trials | Intact | Corrupt | Temp files left |\n|---|---|---|---|---|---|');
for (const f of results.fault) console.log(`| ${f.cand} | ${f.mode} | ${f.trials} | ${f.intact} | ${f.corrupt} ${f.sample.length ? `(${f.sample.join('; ')})` : ''} | ${f.tempLeftovers} |`);
