// Spike S5 seed: copies the generated fixtures into out/seeded/ and plants data Nusic does not
// write itself, so run.mjs can check that a rewrite preserves it. Independent of both candidates:
// ffmpeg, metaflac and hand-made byte splices only.
//   MP3   TXXX:NUSIC_TEST (ffmpeg), PRIV owner "nusic.test" (ffmpeg), experimental frame XNUS (splice)
//   M4A   ----:com.apple.iTunes:NUSIC_TEST freeform atom (splice; stco patched when moov leads mdat)
//   FLAC  NUSIC_TEST Vorbis comment (metaflac), APPLICATION block "NUSI" (metaflac --append)
//   Ogg   NUSIC_TEST Vorbis comment (ffmpeg -c copy)
// Also makes cover.jpg (1200 px, noisy so it is a realistic ~300 KB) and 4-minute "big" files.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fx = join(here, '../../tests/fixtures/generated/audio');
const out = join(here, 'out/seeded');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
const sh = (cmd, args, input) => execFileSync(cmd, args, { stdio: [input ? 'pipe' : 'ignore', 'pipe', 'pipe'], input });
const ff = (...args) => sh('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args]);

// --- byte helpers ---------------------------------------------------------------------------
const syncsafe = (n) => Buffer.from([(n >> 21) & 0x7f, (n >> 14) & 0x7f, (n >> 7) & 0x7f, n & 0x7f]);
const unsyncsafe = (b, o) => (b[o] << 21) | (b[o + 1] << 14) | (b[o + 2] << 7) | b[o + 3];
const box = (type, ...parts) => {
  const body = Buffer.concat(parts);
  const h = Buffer.alloc(8);
  h.writeUInt32BE(8 + body.length);
  h.write(type, 4, 'latin1');
  return Buffer.concat([h, body]);
};
const zero4 = Buffer.alloc(4);

function spliceId3Frame(path, id, body) {
  const b = readFileSync(path);
  if (b.toString('latin1', 0, 3) !== 'ID3' || b[5] !== 0) throw new Error('expected a plain ID3v2 tag from ffmpeg');
  const len = Buffer.alloc(4);
  len.writeUInt32BE(body.length); // v2.3 frame sizes are plain; v2.4 are syncsafe
  const frame = Buffer.concat([Buffer.from(id, 'latin1'), b[3] === 4 ? syncsafe(body.length) : len, Buffer.alloc(2), body]);
  const size = unsyncsafe(b, 6);
  const header = Buffer.from(b.subarray(0, 10));
  syncsafe(size + frame.length).copy(header, 6);
  writeFileSync(path, Buffer.concat([header, frame, b.subarray(10)]));
}

// Walks top-level boxes or the children of a box body.
function* boxes(b, start, end) {
  for (let o = start; o + 8 <= end; ) {
    let size = b.readUInt32BE(o);
    const type = b.toString('latin1', o + 4, o + 8);
    if (size === 1) size = Number(b.readBigUInt64BE(o + 8));
    if (size === 0) size = end - o;
    yield { o, size, type };
    o += size;
  }
}
const child = (b, parent, type, skip = 0) => {
  for (const x of boxes(b, parent.o + 8 + skip, parent.o + parent.size)) if (x.type === type) return x;
  throw new Error(`no ${type}`);
};

function spliceMp4Freeform(path, mean, name, value) {
  const b = readFileSync(path);
  const top = [...boxes(b, 0, b.length)];
  const moov = top.find((x) => x.type === 'moov');
  const mdat = top.find((x) => x.type === 'mdat');
  const udta = child(b, moov, 'udta');
  const meta = child(b, udta, 'meta');
  const ilst = child(b, meta, 'ilst', 4); // meta is a full box
  const dataHead = Buffer.alloc(8);
  dataHead.writeUInt32BE(1, 0); // type 1 = UTF-8, locale 0
  const atom = box('----', box('mean', zero4, Buffer.from(mean)), box('name', zero4, Buffer.from(name)), box('data', dataHead, Buffer.from(value)));
  const d = atom.length;
  const nb = Buffer.concat([b.subarray(0, ilst.o + ilst.size), atom, b.subarray(ilst.o + ilst.size)]);
  for (const x of [moov, udta, meta, ilst]) nb.writeUInt32BE(nb.readUInt32BE(x.o) + d, x.o);
  if (moov.o < mdat.o) {
    // moov precedes mdat: every chunk offset moves by d.
    const m = { o: moov.o, size: moov.size + d };
    for (const trak of boxes(nb, m.o + 8, m.o + m.size)) {
      if (trak.type !== 'trak') continue;
      const stbl = child(nb, child(nb, child(nb, trak, 'mdia'), 'minf'), 'stbl');
      for (const t of boxes(nb, stbl.o + 8, stbl.o + stbl.size)) {
        if (t.type === 'stco') {
          const n = nb.readUInt32BE(t.o + 12);
          for (let i = 0; i < n; i++) nb.writeUInt32BE(nb.readUInt32BE(t.o + 16 + i * 4) + d, t.o + 16 + i * 4);
        } else if (t.type === 'co64') throw new Error('co64 not handled');
      }
    }
  }
  writeFileSync(path, nb);
}

function appendFlacApplication(path, appId, payload) {
  const data = Buffer.concat([Buffer.from(appId, 'latin1'), payload]);
  const hdr = Buffer.from([0x02, (data.length >> 16) & 0xff, (data.length >> 8) & 0xff, data.length & 0xff]);
  sh('metaflac', ['--append', '--block-number=0', path], Buffer.concat([hdr, data]));
}

// --- seed -----------------------------------------------------------------------------------
const priv = ['-metadata', 'id3v2_priv.nusic.test=priv-bytes'];
const keep = 'keep-me';

// v2.4 seeds also carry TMOO, a v2.4-only frame, to show what a forced v2.3 save drops.
function seedMp3(src, dst, v = 4) {
  const v24 = v === 4 ? ['-metadata', 'TMOO=calm'] : [];
  ff('-i', src, '-map', '0', '-c', 'copy', '-id3v2_version', String(v), '-metadata', `NUSIC_TEST=${keep}`, ...priv, ...v24, dst);
  spliceId3Frame(dst, 'XNUS', Buffer.from('nusic-unknown-frame\x00\x01\x02', 'latin1'));
}
function seedM4a(src, dst, faststart) {
  ff('-i', src, '-map', '0', '-c', 'copy', ...(faststart ? ['-movflags', '+faststart'] : []), dst);
  spliceMp4Freeform(dst, 'com.apple.iTunes', 'NUSIC_TEST', keep);
}
function seedFlac(src, dst) {
  copyFileSync(src, dst);
  sh('metaflac', [`--set-tag=NUSIC_TEST=${keep}`, dst]);
  appendFlacApplication(dst, 'NUSI', Buffer.from('nusic-app-block'));
}
function seedOgg(src, dst) {
  ff('-i', src, '-map', '0', '-c', 'copy', `-metadata:s:a:0`, `NUSIC_TEST=${keep}`, dst);
}

seedMp3(join(fx, 'sine-cbr.mp3'), join(out, 'sine.mp3'));
seedMp3(join(fx, 'sine-cbr.mp3'), join(out, 'sine-v23.mp3'), 3);
seedM4a(join(fx, 'sine.m4a'), join(out, 'sine.m4a'), false);
seedM4a(join(fx, 'sine.m4a'), join(out, 'sine-faststart.m4a'), true);
seedFlac(join(fx, 'sine.flac'), join(out, 'sine.flac'));
seedOgg(join(fx, 'sine.ogg'), join(out, 'sine.ogg'));
seedOgg(join(fx, 'sine.opus'), join(out, 'sine.opus'));

// Covers: a realistic 1200 px JPEG (noise defeats compression) and the fixture PNG.
ff('-i', join(fx, 'cover.png'), '-vf', 'scale=1200:1200,noise=alls=12:allf=t', '-q:v', '4', join(out, 'cover.jpg'));
copyFileSync(join(fx, 'cover.png'), join(out, 'cover.png'));

// Big files (4 min of pink noise, real-world sizes) for timing; seeded the same way.
const big = join(here, 'out/big-src');
mkdirSync(big, { recursive: true });
const noise = ['-f', 'lavfi', '-i', 'anoisesrc=c=pink:r=44100:d=240:a=0.3', '-ac', '2'];
const art = ['-i', join(fx, 'cover.png'), '-map', '0:a', '-map', '1:v', '-disposition:v', 'attached_pic'];
const meta = ['-metadata', 'title=Big', '-metadata', 'artist=Nusic Test Tones'];
ff(...noise, ...art, '-c:a', 'libmp3lame', '-b:a', '320k', '-c:v', 'copy', ...meta, join(big, 'big.mp3'));
ff(...noise, ...art, '-c:a', 'aac', '-b:a', '256k', '-c:v', 'copy', ...meta, join(big, 'big.m4a'));
ff(...noise, ...art, '-c:a', 'flac', '-c:v', 'copy', ...meta, join(big, 'big.flac'));
ff(...noise, '-c:a', 'libopus', '-b:a', '160k', ...meta, join(big, 'big.opus'));
ff(...noise, '-c:a', 'libvorbis', '-q:a', '6', ...meta, join(big, 'big.ogg'));
seedMp3(join(big, 'big.mp3'), join(out, 'big.mp3'));
seedM4a(join(big, 'big.m4a'), join(out, 'big.m4a'), false);
seedFlac(join(big, 'big.flac'), join(out, 'big.flac'));
seedOgg(join(big, 'big.opus'), join(out, 'big.opus'));
seedOgg(join(big, 'big.ogg'), join(out, 'big.ogg'));
console.log('seeded', out);
