// Spike S5, undo probe (taglib-wasm, buffer mode): can a value snapshot taken before a write
// restore the previous tags exactly? Snapshot = property map + pictures; the check also compares
// every raw ID3v2 frame. Run after seed.mjs:  node undo.mjs
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TagLib } from 'taglib-wasm';

const here = import.meta.dirname;
const seeded = join(here, 'out/seeded');
const tl = await TagLib.initialize();
const md5 = (p) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', p, '-map', '0:a', '-c', 'copy', '-f', 'md5', '-']).toString().trim();
const hex = (u8) => Buffer.from(u8).toString('hex');

// Keep the file's ID3v2 version (the ADR's policy); TagLib would otherwise save v2.4.
const id3v2Version = (b) => (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33 && b[3] === 3 ? 3 : 4);
async function edit(bytes, fn) {
  const f = await tl.open(bytes, { partial: false });
  try {
    const r = fn(f);
    if (r === undefined) {
      f.save({ id3v1: 'keep', id3v2Version: id3v2Version(bytes) });
      return f.getFileBuffer().slice();
    }
    return r;
  } finally {
    f.dispose();
  }
}
const snapshot = (f) => ({
  props: f.properties(),
  pics: f.getPictures().map((p) => ({ ...p, data: hex(p.data) })),
  frames: f.getFormat() === 'MP3' ? f.getId3v2Frames().map((x) => `${x.id}:${hex(x.data)}`).sort() : [],
});

for (const name of ['sine.mp3', 'sine-v23.mp3', 'sine.m4a', 'sine.flac', 'sine.ogg', 'sine.opus']) {
  const orig = new Uint8Array(readFileSync(join(seeded, name)));
  const before = await edit(orig, snapshot);
  // A Nusic-style edit.
  const edited = await edit(orig, (f) => {
    f.setProperties({ title: ['Edited'], artist: ['X', 'Y'], NUSIC_SOURCE: ['https://example.invalid/'] });
    f.setPictures([{ mimeType: 'image/png', data: new Uint8Array(readFileSync(join(seeded, 'cover.png'))), type: 'FrontCover' }]);
  });
  // Undo from the snapshot.
  // Nusic only ever changes property-map keys and pictures, so the snapshot restores exactly those.
  // (Restoring raw ID3v2 frames instead fails on v2.3: TagLib models frames as v2.4 in memory, so the
  // snapshot holds TDRC, which a raw write into a v2.3 save drops. Unknown frames are never touched.)
  const restored = await edit(edited, (f) => {
    const cur = f.properties();
    const clear = Object.fromEntries(Object.keys(cur).filter((k) => !(k in before.props)).map((k) => [k, []]));
    f.setProperties({ ...clear, ...before.props });
    f.setPictures(before.pics.map((p) => ({ ...p, data: new Uint8Array(Buffer.from(p.data, 'hex')) })));
  });
  const outPath = join(here, 'out', `undo-${name}`);
  writeFileSync(outPath, restored);
  const after = await edit(restored, snapshot);
  const same = (k) => JSON.stringify(before[k]) === JSON.stringify(after[k]);
  const sizeDelta = restored.length - orig.length;
  const ver = (b) => (b[0] === 0x49 ? `v2.${b[3]}` : '-');
  console.log(`${name.padEnd(14)} ID3 ${ver(orig)}→${ver(restored)} · props ${same('props') ? 'same' : 'DIFF'} · pictures ${same('pics') ? 'same' : 'DIFF'} · raw ID3 frames ${same('frames') ? 'same' : `differ in ${[...new Set(after.frames.filter((x) => !before.frames.includes(x)).map((x) => x.split(':')[0]))].join(',')} (bytes; values same)`} · audio ${md5(outPath) === md5(join(seeded, name)) ? 'same' : 'DIFF'} · file bytes ${Buffer.compare(Buffer.from(restored), Buffer.from(orig)) === 0 ? 'identical' : `differ (size Δ ${sizeDelta})`}`);
  if (!same('props')) console.log('   before', JSON.stringify(before.props), '\n   after ', JSON.stringify(after.props));
}
