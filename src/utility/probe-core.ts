// The Library Doctor's prober (phase-4 §4.8, ADR-291): the reading of untrusted bytes the Doctor
// needs, done here so main never parses them (security.md threat 4).
//   - Where a file's audio frames are: past an ID3v2 tag, before ID3v1 and APEv2 tags, FLAC's
//     metadata blocks, a WAV's `data` chunk, an MP4's `mdat` boxes.
//   - An MP3's first frame and its seek header: Xing, Info, VBRI or none (ADR-018).
//   - With `hash`, a SHA-256 of the audio frames only (data-model.md `audio_hash`), so a tag edit
//     doesn't change it. Ogg is hashed by packet, leaving out each stream's comment packet: a
//     longer comment header renumbers every page.
//   - The seek-header fix (ADR-293): an MP3 without one gets the first frame of ffmpeg's
//     stream-copy remux put in front of its own first frame, only if the remux's audio frames
//     hash the same as the file's; undo cuts that frame out again if it is still the same bytes.
//     Written like a tag (security.md §8): a sibling copy, fsync, rename over the original.
// Runs in the prober utility process; no Electron APIs.
import { createHash, randomUUID, type Hash } from 'node:crypto';
import { constants, createReadStream } from 'node:fs';
import { access, open, realpath, stat, unlink, type FileHandle } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fsyncFolder, renameOver } from '../main/util/atomic';
import { isInside } from '../main/util/paths';
import { TEMP_FILE_PREFIX } from '../shared/constants';
import { extensionOf } from '../shared/scanner-protocol';

export type SeekHeader = 'xing' | 'info' | 'vbri' | 'none';

export interface ProbeFile {
  id: number;
  path: string;
  /** The library root (or work folder) the file's real path must stay inside. */
  within: string;
}
/** Put the first frame of `from` (a remux) in, or `cut` the first frame if it hashes to that. */
export interface SpliceFile extends ProbeFile {
  from: { path: string; within: string } | null;
  cut: string | null;
  /** Writes nothing: answers with the sha the splice would put in. */
  dry?: boolean;
}
export type ProbeJob = { files: ProbeFile[]; hash: boolean } | { splice: SpliceFile[] };

export type SpliceError = 'path' | 'readonly' | 'changed' | 'failed';
export type SpliceReply =
  { id: number; ok: true; sha: string } | { id: number; ok: false; error: SpliceError };

export type ProbeReply =
  | {
      id: number;
      ok: true;
      size: number;
      /** The audio frames: [start, end). */
      start: number;
      end: number;
      /** An MP3's first frame: where it starts, its length and its seek header. */
      mp3: { at: number; len: number; header: SeekHeader } | null;
      hash: string | null;
    }
  | { id: number; ok: false };

/** An MP3 frame's first frame is looked for this far past the tags. */
const SYNC_WINDOW = 64 * 1024;
const L3_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const L3_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const RATES = [44_100, 48_000, 32_000];

async function read(fh: FileHandle, at: number, n: number): Promise<Buffer> {
  const b = Buffer.alloc(Math.max(0, n));
  const { bytesRead } = await fh.read(b, 0, b.length, at);
  return b.subarray(0, bytesRead);
}

/** The ID3v2 tags at `at` (there may be more than one), skipped. */
async function pastId3v2(fh: FileHandle, at: number, size: number): Promise<number> {
  for (;;) {
    const h = await read(fh, at, 10);
    if (h.length < 10 || h.toString('latin1', 0, 3) !== 'ID3') return at;
    const len = ((h[6] ?? 0) << 21) | ((h[7] ?? 0) << 14) | ((h[8] ?? 0) << 7) | (h[9] ?? 0);
    const next = at + 10 + len + ((h[5] ?? 0) & 0x10 ? 10 : 0);
    if (next > size) return at;
    at = next;
  }
}

/** Where an ID3v1 tag and an APEv2 tag at the end of a file start; else `size`. */
async function beforeTrailers(fh: FileHandle, start: number, size: number): Promise<number> {
  let end = size;
  if (end - start >= 128 && (await read(fh, end - 128, 3)).toString('latin1') === 'TAG') end -= 128;
  const foot = await read(fh, end - 32, 32);
  if (end - start >= 32 && foot.toString('latin1', 0, 8) === 'APETAGEX') {
    const len = foot.readUInt32LE(12) + (foot.readUInt32LE(20) & 0x80000000 ? 32 : 0);
    if (len <= end - start) end -= len;
  }
  return end;
}

/** A Layer III frame header at `i`: its length and side-information size, else null. */
export function frameAt(b: Uint8Array, i: number): { len: number; side: number } | null {
  if (i + 4 > b.length || b[i] !== 0xff) return null;
  const b1 = b[i + 1] ?? 0;
  const b2 = b[i + 2] ?? 0;
  const ver = (b1 >> 3) & 3; // 0: 2.5, 1: reserved, 2: 2, 3: 1
  if ((b1 & 0xe0) !== 0xe0 || ver === 1 || ((b1 >> 1) & 3) !== 1) return null;
  const br = b2 >> 4;
  const sr = (b2 >> 2) & 3;
  if (br === 0 || br === 15 || sr === 3) return null;
  const v1 = ver === 3;
  const kbps = (v1 ? L3_V1 : L3_V2)[br] ?? 0;
  const rate = (RATES[sr] ?? 44_100) / (v1 ? 1 : ver === 2 ? 2 : 4);
  const mono = (b[i + 3] ?? 0) >> 6 === 3;
  return {
    len: Math.floor(((v1 ? 144_000 : 72_000) * kbps) / rate) + ((b2 >> 1) & 1),
    side: v1 ? (mono ? 17 : 32) : mono ? 9 : 17,
  };
}

/**
 * The first MP3 frame within the window: a frame header followed by another one (or the end),
 * so a stray 0xFF in junk isn't taken for one. Its seek header sits after the side information
 * (Xing, Info) or 32 bytes in (VBRI).
 */
export function firstFrame(
  b: Uint8Array,
  base: number,
  audioBytes: number,
): { at: number; len: number; header: SeekHeader } | null {
  for (let i = 0; i + 4 <= b.length; i++) {
    const f = frameAt(b, i);
    if (!f) continue;
    const next = i + f.len;
    if (next !== audioBytes && !frameAt(b, next) && next + 4 <= b.length) continue;
    const tag = (o: number): string => Buffer.from(b.subarray(o, o + 4)).toString('latin1');
    const x = tag(i + 4 + f.side);
    const header: SeekHeader =
      x === 'Xing' ? 'xing' : x === 'Info' ? 'info' : tag(i + 36) === 'VBRI' ? 'vbri' : 'none';
    return { at: base + i, len: f.len, header };
  }
  return null;
}

/** FLAC: past "fLaC" and every metadata block. */
async function flacAudio(fh: FileHandle, at: number, size: number): Promise<number | null> {
  if ((await read(fh, at, 4)).toString('latin1') !== 'fLaC') return null;
  at += 4;
  for (let last = false; !last;) {
    const h = await read(fh, at, 4);
    if (h.length < 4) return null;
    last = ((h[0] ?? 0) & 0x80) !== 0;
    at += 4 + h.readUIntBE(1, 3);
    if (at > size) return null;
  }
  return at;
}

/** Chunks or boxes: [type, payload start, payload end]. */
type Range = [string, number, number];

async function wavData(fh: FileHandle, size: number): Promise<Range | null> {
  for (let at = 12; at + 8 <= size;) {
    const h = await read(fh, at, 8);
    const len = h.readUInt32LE(4);
    const id = h.toString('latin1', 0, 4);
    if (id === 'data') return [id, at + 8, Math.min(size, at + 8 + len)];
    at += 8 + len + (len & 1);
  }
  return null;
}

async function mp4Data(fh: FileHandle, size: number): Promise<Range[]> {
  const out: Range[] = [];
  for (let at = 0; at + 8 <= size;) {
    const h = await read(fh, at, 16);
    let len = h.readUInt32BE(0);
    let head = 8;
    if (len === 1 && h.length >= 16) {
      len = Number(h.readBigUInt64BE(8));
      head = 16;
    } else if (len === 0) len = size - at;
    if (len < head) break;
    if (h.toString('latin1', 4, 8) === 'mdat')
      out.push(['mdat', at + head, Math.min(size, at + len)]);
    at += len;
  }
  return out;
}

async function hashRanges(path: string, ranges: readonly Range[], h: Hash): Promise<void> {
  for (const [, start, end] of ranges) {
    if (end <= start) continue;
    for await (const chunk of createReadStream(path, { start, end: end - 1 }))
      h.update(chunk as Buffer);
  }
}

/**
 * Ogg: every packet's bytes in file order, except packet 1 of each logical stream (the comment
 * header of Vorbis and Opus alike). Returns false when the pages don't parse.
 */
async function hashOgg(fh: FileHandle, size: number, h: Hash): Promise<boolean> {
  const packet = new Map<number, number>(); // serial → index of the packet in progress
  for (let at = 0; at < size;) {
    const head = await read(fh, at, 27);
    if (head.length < 27 || head.toString('latin1', 0, 4) !== 'OggS') return false;
    const serial = head.readUInt32LE(14);
    const lacing = await read(fh, at + 27, head[26] ?? 0);
    const start = at + 27 + lacing.length;
    const body = await read(
      fh,
      start,
      lacing.reduce((a, n) => a + n, 0),
    );
    let index = packet.get(serial) ?? 0;
    let o = 0;
    for (const n of lacing) {
      if (index !== 1) h.update(body.subarray(o, o + n));
      o += n;
      if (n < 255) index++;
    }
    packet.set(serial, index);
    if (o > body.length) return false;
    at = start + o;
  }
  return true;
}

/** Probes one file. Never throws: a file that can't be read or parsed is `ok: false`. */
export async function probeFile(f: ProbeFile, hash: boolean): Promise<ProbeReply> {
  const fail: ProbeReply = { id: f.id, ok: false };
  let real: string;
  try {
    real = await realpath(f.path);
    if (!isInside(real, await realpath(f.within))) return fail;
  } catch {
    return fail;
  }
  const ext = extensionOf(real);
  let fh: FileHandle | undefined;
  try {
    fh = await open(real, 'r');
    const { size } = await fh.stat();
    const h = hash ? createHash('sha256') : null;
    let start = 0;
    let end = size;
    let ranges: Range[] = [];
    let mp3: Extract<ProbeReply, { ok: true }>['mp3'] = null;
    if (ext === '.mp3' || ext === '.aac') {
      start = await pastId3v2(fh, 0, size);
      end = await beforeTrailers(fh, start, size);
      if (ext === '.mp3') mp3 = firstFrame(await read(fh, start, SYNC_WINDOW), start, end - start);
      // A seek header is not audio: the same frames with and without one hash the same (ADR-293).
      const from = mp3 && mp3.header !== 'none' ? mp3.at + mp3.len : (mp3?.at ?? start);
      ranges = [['audio', from, end]];
    } else if (ext === '.flac') {
      const at = await flacAudio(fh, await pastId3v2(fh, 0, size), size);
      if (at === null) return fail;
      start = at;
      end = await beforeTrailers(fh, start, size);
      ranges = [['audio', start, end]];
    } else if (ext === '.wav') {
      const data = await wavData(fh, size);
      if (!data) return fail;
      [, start, end] = data;
      ranges = [data];
    } else if (ext === '.m4a') {
      ranges = await mp4Data(fh, size);
      if (ranges.length === 0) return fail;
      start = ranges[0]?.[1] ?? 0;
      end = ranges.at(-1)?.[2] ?? size;
    } else if (ext === '.ogg' || ext === '.oga' || ext === '.opus') {
      if (h && !(await hashOgg(fh, size, h))) return fail;
    } else return fail;
    if (h && ranges.length > 0) await hashRanges(real, ranges, h);
    return { id: f.id, ok: true, size, start, end, mp3, hash: h ? h.digest('hex') : null };
  } catch {
    return fail;
  } finally {
    await fh?.close();
  }
}

const sha256 = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

async function readFrom(path: string, at: number, n: number): Promise<Buffer> {
  const fh = await open(path, 'r');
  try {
    return await read(fh, at, n);
  } finally {
    await fh.close();
  }
}

/** One seek-header fix or its undo, checked against the file as it is now. Never throws. */
export async function spliceFile(j: SpliceFile): Promise<SpliceReply> {
  const fail = (error: SpliceError): SpliceReply => ({ id: j.id, ok: false, error });
  const real = await realpath(j.path).catch(() => null);
  const within = await realpath(j.within).catch(() => null);
  if (!real || !within || !isInside(real, within) || extensionOf(real) !== '.mp3')
    return fail('path');
  const writable = await access(real, constants.W_OK).then(
    () => true,
    () => false,
  );
  if (!writable) return fail('readonly');
  const o = await probeFile({ id: j.id, path: real, within }, j.from !== null);
  if (!o.ok || !o.mp3) return fail('changed');
  let frame: Buffer;
  let cut = 0;
  if (j.from) {
    const r = await probeFile({ id: j.id, ...j.from }, true);
    if (o.mp3.header !== 'none' || !r.ok || !r.mp3 || r.mp3.header === 'none')
      return fail('changed');
    if (r.hash !== o.hash) return fail('changed'); // not the same audio: nothing is written
    frame = await readFrom(await realpath(j.from.path), r.mp3.at, r.mp3.len);
  } else {
    frame = await readFrom(real, o.mp3.at, o.mp3.len);
    if (o.mp3.header === 'none' || sha256(frame) !== j.cut) return fail('changed');
    cut = o.mp3.len;
  }
  // A dry run checks everything and names the frame, so main can save the undo first (ADR-466).
  if (j.dry === true) return { id: j.id, ok: true, sha: sha256(frame) };
  const at = o.mp3.at;
  const dir = dirname(real);
  const tmp = join(dir, `${TEMP_FILE_PREFIX}${randomUUID()}-${basename(real)}`);
  try {
    const { mode } = await stat(real);
    const out = await open(tmp, 'wx', mode);
    try {
      const copy = async (start: number, end: number): Promise<void> => {
        if (end <= start) return;
        for await (const chunk of createReadStream(real, { start, end: end - 1 }))
          await out.write(chunk as Buffer);
      };
      await copy(0, at);
      if (cut === 0) await out.write(frame);
      await copy(at + cut, o.size);
      await out.sync();
    } finally {
      await out.close();
    }
    await renameOver(tmp, real);
    await fsyncFolder(dir);
    return { id: j.id, ok: true, sha: sha256(frame) };
  } catch (e) {
    // The name only: a message can carry the path.
    process.stderr.write(`prober: ${e instanceof Error ? e.name : 'error'}\n`);
    return fail('failed');
  } finally {
    await unlink(tmp).catch(() => undefined);
  }
}

/** One job: each file in turn, each answer posted as soon as it is known. */
export async function runProbeJob(
  job: ProbeJob,
  post: (r: ProbeReply | SpliceReply) => void,
): Promise<void> {
  if ('splice' in job) for (const f of job.splice) post(await spliceFile(f));
  else for (const f of job.files) post(await probeFile(f, job.hash));
}
