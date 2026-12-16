// Zip extraction for tool archives (phase-2 §2.1, ADR-091). Node has inflate but no zip reader,
// and a zip package would be a new dependency (rule 8), so this reads the central directory
// itself. The archive's SHA-256 is checked before this runs; the archive is still treated as
// hostile. Every entry is checked before anything is written: printable ASCII names that are
// safe relative paths on every OS, no symlinks or special files, no encryption, stored or
// deflate only, no zip64, and entry-count and size limits. Each file is written once (never
// over an existing one), stops at its declared size, and must match its CRC-32.
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, open, writeFile, type FileHandle } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { crc32, createInflateRaw } from 'node:zlib';
import { err, ok, type Result } from '../../shared/result';
import { RelPathSchema } from './layout';

export interface ZipLimits {
  entries: number;
  /** All entries' declared sizes together. */
  totalBytes: number;
  fileBytes: number;
}

/** yt-dlp's unpacked builds have up to ~180 entries and 140 MB; ffmpeg's ~240 and 530 MB. */
export const ZIP_LIMITS: ZipLimits = {
  entries: 2_000,
  totalBytes: 1024 ** 3,
  fileBytes: 512 * 1024 ** 2,
};

interface Entry {
  name: string;
  dir: boolean;
  method: number;
  crc: number;
  csize: number;
  usize: number;
  offset: number;
  /** Unix permission bits when the archive was made on Unix, else 0. */
  mode: number;
}

const SIG_END = 0x06054b50;
const SIG_CENTRAL = 0x02014b50;
const SIG_LOCAL = 0x04034b50;
const MAX_32 = 0xffffffff;

const bad = (detail: string): Result<never> =>
  err('TOOL_ARCHIVE_INVALID', 'error.tool.archiveInvalid', detail);

/**
 * A segment that is a plain file name on Linux, macOS and Windows: no reserved device names,
 * no `:` (NTFS streams) or other characters Windows refuses, no trailing dot or space.
 */
const SAFE_SEGMENT =
  /^(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[^<>:"|?*\\/\p{Cc}]*[^<>:"|?*\\/\p{Cc}. ]$/iu;

export function safeRelPath(p: string): boolean {
  return RelPathSchema.safeParse(p).success && p.split('/').every((s) => SAFE_SEGMENT.test(s));
}

async function readAt(fh: FileHandle, position: number, length: number): Promise<Buffer> {
  const buf = Buffer.alloc(length);
  const { bytesRead } = await fh.read(buf, 0, length, position);
  if (bytesRead !== length) throw new Error('short read');
  return buf;
}

/** The central directory, with every entry checked. `end` is where file data must stop. */
async function readEntries(
  fh: FileHandle,
  size: number,
  limits: ZipLimits,
): Promise<Result<{ entries: Entry[]; end: number }>> {
  const tailLength = Math.min(size, 22 + 0xffff);
  const tail = await readAt(fh, size - tailLength, tailLength);
  const sig = Buffer.alloc(4);
  sig.writeUInt32LE(SIG_END);
  const at = tail.lastIndexOf(sig);
  if (at < 0 || at + 22 > tail.length) return bad('no central directory');
  const count = tail.readUInt16LE(at + 10);
  const cdSize = tail.readUInt32LE(at + 12);
  const cdOffset = tail.readUInt32LE(at + 16);
  if (tail.readUInt16LE(at + 4) !== 0 || tail.readUInt16LE(at + 6) !== 0) return bad('multi-disk');
  if (tail.readUInt16LE(at + 8) !== count) return bad('multi-disk');
  if (count === 0xffff || cdSize === MAX_32 || cdOffset === MAX_32) return bad('zip64');
  if (at + 22 + tail.readUInt16LE(at + 20) !== tail.length) return bad('trailing data');
  if (count > limits.entries) return bad('too many entries');
  if (cdOffset + cdSize > size - tailLength + at) return bad('central directory out of range');

  const cd = await readAt(fh, cdOffset, cdSize);
  const entries: Entry[] = [];
  const seen = new Set<string>();
  let total = 0;
  for (let i = 0, p = 0; i < count; i++) {
    if (p + 46 > cd.length || cd.readUInt32LE(p) !== SIG_CENTRAL) return bad('central directory');
    const host = cd.readUInt16LE(p + 4) >> 8;
    const flags = cd.readUInt16LE(p + 8);
    const method = cd.readUInt16LE(p + 10);
    const crc = cd.readUInt32LE(p + 16);
    const csize = cd.readUInt32LE(p + 20);
    const usize = cd.readUInt32LE(p + 24);
    const nameLength = cd.readUInt16LE(p + 28);
    const external = cd.readUInt32LE(p + 38);
    const offset = cd.readUInt32LE(p + 42);
    const raw = cd.subarray(p + 46, p + 46 + nameLength);
    p += 46 + nameLength + cd.readUInt16LE(p + 30) + cd.readUInt16LE(p + 32);
    if (p > cd.length) return bad('central directory');

    const text = raw.toString('latin1');
    if (!/^[\x20-\x7e]+$/.test(text)) return bad('entry name');
    const dir = text.endsWith('/');
    const name = dir ? text.slice(0, -1) : text;
    if (!safeRelPath(name)) return bad('unsafe path');
    const mode = host === 3 ? external >>> 16 : 0;
    const type = mode & 0o170000;
    if (type === 0o120000) return bad('symlink');
    if (type !== 0 && type !== 0o100000 && type !== 0o040000) return bad('special file');
    if ((flags & 0x41) !== 0) return bad('encrypted');
    if (method !== 0 && method !== 8) return bad('compression method');
    if (method === 0 && csize !== usize) return bad('size');
    if (csize === MAX_32 || usize === MAX_32 || offset === MAX_32) return bad('zip64');
    total += usize;
    if (usize > limits.fileBytes || total > limits.totalBytes) return bad('too large');
    const key = name.toLowerCase(); // one name per file on case-insensitive file systems too
    if (seen.has(key)) return bad('duplicate entry');
    seen.add(key);
    entries.push({ name, dir: dir || type === 0o040000, method, crc, csize, usize, offset, mode });
  }
  return ok({ entries, end: cdOffset });
}

/**
 * Extracts the files `map` keeps into `dest` (an empty folder). `map` turns an archive path
 * into a path inside `dest`, or null to leave the file out. Returns the number of files written.
 */
export async function extractZip(
  archive: string,
  dest: string,
  map: (path: string) => string | null,
  limits: ZipLimits = ZIP_LIMITS,
): Promise<Result<number>> {
  const fh = await open(archive, 'r');
  try {
    const listed = await readEntries(fh, (await fh.stat()).size, limits);
    if (!listed.ok) return listed;
    const targets = new Set<string>();
    for (const e of listed.value.entries) {
      const rel = e.dir ? null : map(e.name);
      if (rel === null) continue;
      if (!safeRelPath(rel) || targets.has(rel.toLowerCase())) return bad('unsafe target');
      targets.add(rel.toLowerCase());

      const local = await readAt(fh, e.offset, 30);
      if (local.readUInt32LE(0) !== SIG_LOCAL) return bad('local header');
      const nameLength = local.readUInt16LE(26);
      const localName = (await readAt(fh, e.offset + 30, nameLength)).toString('latin1');
      if (localName !== e.name) return bad('local header'); // both copies must agree
      const start = e.offset + 30 + nameLength + local.readUInt16LE(28);
      if (start + e.csize > listed.value.end) return bad('data out of range');

      const out = join(dest, ...rel.split('/'));
      await mkdir(dirname(out), { recursive: true });
      const mode = (e.mode & 0o111) !== 0 ? 0o755 : 0o644; // keep the executable bit
      if (e.csize === 0) {
        if (e.usize !== 0 || e.crc !== 0) return bad('checksum');
        await writeFile(out, '', { flag: 'wx', mode });
        continue;
      }
      let bytes = 0;
      let crc = 0;
      const check = async function* (source: AsyncIterable<Buffer>): AsyncGenerator<Buffer> {
        for await (const chunk of source) {
          bytes += chunk.byteLength;
          if (bytes > e.usize) throw new Error('larger than declared'); // stops a bomb early
          crc = crc32(chunk, crc);
          yield chunk;
        }
      };
      const input = createReadStream(archive, { start, end: start + e.csize - 1 });
      // 'wx' never replaces anything already there, a symlink included.
      const output = createWriteStream(out, { flags: 'wx', mode });
      try {
        if (e.method === 8) await pipeline(input, createInflateRaw(), check, output);
        else await pipeline(input, check, output);
      } catch {
        return bad('data');
      }
      if (bytes !== e.usize || crc !== e.crc) return bad('checksum');
    }
    return ok(targets.size);
  } finally {
    await fh.close();
  }
}
