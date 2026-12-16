// The two candidate TagWriter implementations, shaped like the app's future interface:
// write(path, tags, { id3v2Version }) edits the file at `path` in place. run.mjs wraps this
// in the atomic temp-copy + fsync + rename dance, so `path` is always the temp copy.
// id3v2Version: 3 | 4 forces that version; 'preserve' keeps an existing tag's version and
// uses v2.4 only for a file that has no ID3v2 tag yet (the policy the ADR proposes).
import { randomUUID } from 'node:crypto';
import {
  accessSync, closeSync, constants, fchmodSync, fsyncSync, openSync, readFileSync, readSync, realpathSync,
  renameSync, rmSync, statSync, writeFileSync, writeSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

export function existingId3v2Version(path) {
  const b = Buffer.alloc(4);
  const fd = openSync(path, 'r');
  try {
    readSync(fd, b, 0, 4, 0);
  } finally {
    closeSync(fd);
  }
  return b.toString('latin1', 0, 3) === 'ID3' && (b[3] === 3 || b[3] === 4) ? b[3] : undefined;
}
const resolveId3 = (path, v) => (v === 'preserve' ? (existingId3v2Version(path) ?? 4) : v);

/** @typedef {{ title: string, artists: string[], album: string, albumArtist: string,
 *   track: number, trackTotal: number, disc: number, discTotal: number, year: number,
 *   genres: string[], cover: { mime: string, data: Uint8Array }, source: string }} NusicTags */

// --- taglib-wasm ----------------------------------------------------------------------------
let t0 = performance.now();
const { TagLib } = await import('taglib-wasm');
const taglib = await TagLib.initialize();
export const wasmInitMs = performance.now() - t0;
export const wasmVersion = taglib.version();

function applyWasm(f, t, id3v2Version) {
  f.setProperties({
    title: [t.title],
    artist: t.artists,
    album: [t.album],
    albumArtist: [t.albumArtist],
    trackNumber: [String(t.track)],
    totalTracks: [String(t.trackTotal)],
    discNumber: [String(t.disc)],
    totalDiscs: [String(t.discTotal)],
    date: [String(t.year)],
    genre: t.genres,
    NUSIC_SOURCE: [t.source], // unknown key: TXXX / Vorbis field / ----:com.apple.iTunes freeform
  });
  f.setPictures([{ mimeType: t.cover.mime, data: t.cover.data, type: 'FrontCover', description: '' }]);
  // Update an ID3v1 block only if the file already has one; never add one.
  const id3v1 = f.getFormat() === 'MP3' && f.hasId3Tags().v1 ? 'write' : 'keep';
  if (!f.save({ id3v2Version, id3v1 })) throw new Error('taglib-wasm save() returned false');
}

// Path mode: WASI, seek-based; save() rewrites `path` in place (run.mjs hands it a temp copy).
export async function writeTaglibWasm(path, t, { id3v2Version }) {
  const f = await taglib.open(path);
  try {
    applyWasm(f, t, resolveId3(path, id3v2Version));
  } finally {
    f.dispose();
  }
}

// Buffer mode, the shape the ADR proposes: the library only sees bytes; Nusic's own code writes
// a temp sibling, copies the mode, fsyncs and renames. No WASI preopens, so any path Node can
// open works (Windows UNC paths and drives mounted after start included).
const MAX_BYTES = 512 * 2 ** 20;
export async function writeTaglibWasmBuffer(path, t, { id3v2Version, atomic = true }) {
  const real = realpathSync(path); // never replace a symlink with a regular file
  accessSync(real, constants.W_OK); // rename would bypass a read-only file's mode: refuse instead
  const st = statSync(real);
  if (st.size > MAX_BYTES) throw new Error('file too large to retag');
  const bytes = readFileSync(real);
  const v = id3v2Version === 'preserve'
    ? (bytes.toString('latin1', 0, 3) === 'ID3' && (bytes[3] === 3 || bytes[3] === 4) ? bytes[3] : 4)
    : id3v2Version;
  const f = await taglib.open(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length), { partial: false });
  let out;
  try {
    applyWasm(f, t, v);
    out = f.getFileBuffer();
  } finally {
    f.dispose();
  }
  if (!atomic) return writeFileSync(real, out); // fault-injection control only
  const tmp = join(dirname(real), `.nusic-tmp-${randomUUID()}-${basename(real)}`);
  try {
    const fd = openSync(tmp, 'wx');
    try {
      writeSync(fd, out);
      if (process.platform !== 'win32') fchmodSync(fd, st.mode & 0o7777);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, real); // ponytail: Windows needs a short retry on EPERM/EBUSY (file open elsewhere)
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
  if (process.platform !== 'win32') {
    const dfd = openSync(dirname(real), 'r');
    try {
      fsyncSync(dfd);
    } finally {
      closeSync(dfd);
    }
  }
}

// --- node-taglib-sharp ----------------------------------------------------------------------
t0 = performance.now();
const ts = await import('node-taglib-sharp');
export const sharpLoadMs = performance.now() - t0;
const {
  File, Picture, PictureType, ByteVector, TagTypes, Id3v2Settings, MpegAudioFileSettings,
  Id3v2UserTextInformationFrame, Id3v2FrameClassType,
} = ts;
// Never create an ID3v1 tag (TagLib# default is ID3v1 + ID3v2); existing ones are still updated.
MpegAudioFileSettings.defaultTagTypes = TagTypes.Id3v2;

export function writeTaglibSharp(path, t, { id3v2Version }) {
  // TagLib# keeps an existing tag's version unless forced; new tags get defaultVersion.
  Id3v2Settings.defaultVersion = id3v2Version === 'preserve' ? 4 : id3v2Version;
  Id3v2Settings.forceDefaultVersion = id3v2Version !== 'preserve';
  const f = File.createFromPath(path);
  try {
    const tag = f.tag;
    tag.title = t.title;
    tag.performers = t.artists;
    tag.album = t.album;
    tag.albumArtists = [t.albumArtist];
    tag.track = t.track;
    tag.trackCount = t.trackTotal;
    tag.disc = t.disc;
    tag.discCount = t.discTotal;
    tag.year = t.year;
    tag.genres = t.genres;
    tag.pictures = [
      Picture.fromFullData(ByteVector.fromByteArray(t.cover.data), PictureType.FrontCover, t.cover.mime, ''),
    ];
    setCustomSharp(f, 'NUSIC_SOURCE', t.source);
    f.save();
  } finally {
    f.dispose();
  }
}

// TagLib# has no format-agnostic custom field: one branch per tag type.
function setCustomSharp(f, key, value) {
  const id3 = f.getTag(TagTypes.Id3v2, false);
  if (id3) {
    const frames = id3.getFramesByClassType(Id3v2FrameClassType.UserTextInformationFrame);
    let fr = Id3v2UserTextInformationFrame.findUserTextInformationFrame(frames, key);
    if (!fr) {
      fr = Id3v2UserTextInformationFrame.fromDescription(key);
      id3.addFrame(fr);
    }
    fr.text = [value];
  }
  f.getTag(TagTypes.Xiph, false)?.setFieldAsStrings(key, value);
  f.getTag(TagTypes.Apple, false)?.setItunesStrings('com.apple.iTunes', key, value);
}

export const candidates = {
  'taglib-wasm (buffer)': writeTaglibWasmBuffer,
  'taglib-wasm': writeTaglibWasm,
  'node-taglib-sharp': writeTaglibSharp,
};
// Candidates that do their own atomic write (run.mjs must not wrap them).
export const selfAtomic = new Set(['taglib-wasm (buffer)']);
