// The TagWriter on the managed ffmpeg (ADR-120), until taglib-wasm is approved (ADR-009). ffmpeg
// parses the file in its own process, never main. Each write:
//   1. resolves symlinks and checks the real path is inside `within`, and that it is writable;
//   2. checks the bytes start like the format its extension names, and forces that demuxer, so
//      a playlist or HLS file posing as audio is never followed (security.md threat 5);
//   3. reads the current tags with ffprobe, drops the fields Nusic owns and adds the new values;
//   4. remuxes with a stream copy (the audio packets stay as they are) into a hidden temp file
//      beside the original, with the tags in an ffmetadata file: no tag text on a command line;
//   5. fsyncs it, renames it over the original and fsyncs the folder.
// What a remux cannot keep or write is listed in ADR-120.
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { access, chmod, open, realpath, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../../shared/result';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { isInside } from '../util/paths';
import {
  taggable,
  type Picture,
  type Taggable,
  type Tags,
  type TagWriter,
  type WriteOptions,
} from './tag-writer';

interface Format {
  demuxer: string;
  muxer: string;
  /** Vorbis comments (FLAC, Ogg) rather than ID3 or MP4 atoms. */
  vorbis: boolean;
  /** Ogg has no picture streams: the cover is a METADATA_BLOCK_PICTURE comment. */
  pictureComment: boolean;
  magic: (head: Buffer) => boolean;
}

const at = (head: Buffer, text: string, offset = 0): boolean =>
  head.subarray(offset, offset + text.length).toString('latin1') === text;
const id3 = (h: Buffer): boolean => at(h, 'ID3');

export const FORMATS: Record<Taggable, Format> = {
  mp3: {
    demuxer: 'mp3',
    muxer: 'mp3',
    vorbis: false,
    pictureComment: false,
    magic: (h) => id3(h) || (h[0] === 0xff && ((h[1] ?? 0) & 0xe0) === 0xe0),
  },
  m4a: {
    demuxer: 'mov',
    muxer: 'ipod',
    vorbis: false,
    pictureComment: false,
    magic: (h) => at(h, 'ftyp', 4),
  },
  flac: {
    demuxer: 'flac',
    muxer: 'flac',
    vorbis: true,
    pictureComment: false,
    magic: (h) => at(h, 'fLaC') || id3(h),
  },
  ogg: {
    demuxer: 'ogg',
    muxer: 'ogg',
    vorbis: true,
    pictureComment: true,
    magic: (h) => at(h, 'OggS'),
  },
  opus: {
    demuxer: 'ogg',
    muxer: 'opus',
    vorbis: true,
    pictureComment: true,
    magic: (h) => at(h, 'OggS'),
  },
};

/**
 * Every name the fields Nusic owns go by, as ffmpeg reports them (its generic names, ID3 frame
 * names, Vorbis names), lower case. These are dropped before the new values go in.
 */
const OWNED = new Set([
  'title',
  'artist',
  'artists',
  'album',
  'album_artist',
  'albumartist',
  'album artist',
  'track',
  'tracknumber',
  'tracktotal',
  'totaltracks',
  'disc',
  'discnumber',
  'disctotal',
  'totaldiscs',
  'date',
  'year',
  'genre',
  'metadata_block_picture',
  'encoder', // ffmpeg writes its own
]);

/** Values in one field until the writer can store them apart (ADR-120). */
export const JOIN = '; ';

const ProbeSchema = z.object({
  format: z.object({ tags: z.record(z.string(), z.string()).optional() }).optional(),
  streams: z.array(z.object({ tags: z.record(z.string(), z.string()).optional() })).optional(),
});

/**
 * ffmetadata escapes `=`, `;`, `#`, `\` and newlines with a backslash, and reads a backslash
 * before any character as that character. `[` is escaped too, defensively: a key from the file
 * shaped like `[STREAM]` or `[CHAPTER]` must never be read as a section header.
 */
const escape = (s: string): string =>
  s.replace(/\r/gu, '').replace(/[=;#\\\n[]/gu, (c) => `\\${c}`);

/** A FLAC picture block, base64: how Vorbis comments in Ogg carry a cover (type 3, front). */
export function pictureBlock(p: Picture): string {
  const u32 = (n: number): Buffer => {
    const b = Buffer.alloc(4);
    b.writeUInt32BE(n);
    return b;
  };
  const mime = Buffer.from(p.mime, 'latin1');
  const parts = [u32(3), u32(mime.length), mime, u32(0), u32(p.width), u32(p.height)];
  return Buffer.concat([...parts, u32(24), u32(0), u32(p.data.byteLength), p.data]).toString(
    'base64',
  );
}

const position = (p: Tags['track']): string =>
  p ? (p.total ? `${String(p.no)}/${String(p.total)}` : String(p.no)) : '';

/** The new tag set: what the file had, less the fields Nusic owns, plus the new values. */
export function tagLines(kind: Taggable, tags: Tags, existing: Record<string, string>): string[] {
  const f = FORMATS[kind];
  const owned = new Set([...OWNED, ...Object.keys(tags.custom).map((k) => k.toLowerCase())]);
  const out: [string, string][] = Object.entries(existing).filter(
    ([k]) => !owned.has(k.toLowerCase()),
  );
  const put = (key: string, value: string): void => {
    if (value !== '') out.push([key, value]);
  };
  put(f.vorbis ? 'TITLE' : 'title', tags.title);
  put(f.vorbis ? 'ARTIST' : 'artist', tags.artists.join(JOIN));
  put(f.vorbis ? 'ALBUM' : 'album', tags.album ?? '');
  put(f.vorbis ? 'ALBUMARTIST' : 'album_artist', tags.albumArtists.join(JOIN));
  if (f.vorbis) {
    put('TRACKNUMBER', tags.track ? String(tags.track.no) : '');
    put('TRACKTOTAL', tags.track?.total ? String(tags.track.total) : '');
    put('DISCNUMBER', tags.disc ? String(tags.disc.no) : '');
    put('DISCTOTAL', tags.disc?.total ? String(tags.disc.total) : '');
  } else {
    put('track', position(tags.track));
    put('disc', position(tags.disc));
  }
  put(f.vorbis ? 'DATE' : 'date', tags.year ? String(tags.year) : '');
  put(f.vorbis ? 'GENRE' : 'genre', tags.genres.join(JOIN));
  // MP4 has no place ffmpeg writes these to (ADR-120); ID3 gets TXXX, Vorbis a comment.
  if (kind !== 'm4a') for (const [k, v] of Object.entries(tags.custom)) put(k, v);
  if (f.pictureComment && tags.cover) put('METADATA_BLOCK_PICTURE', pictureBlock(tags.cover));
  return [';FFMETADATA1', ...out.map(([k, v]) => `${escape(k)}=${escape(v)}`)];
}

/** Flushes a file or folder. Folders can't be opened on Windows; that is skipped. */
async function fsync(path: string): Promise<void> {
  const fh = await open(path, 'r').catch(() => null);
  if (!fh) return;
  try {
    await fh.sync();
  } catch {
    // some filesystems refuse fsync on folders
  } finally {
    await fh.close();
  }
}

/** Windows refuses a rename over a file another program holds; that is retried for 2 s. */
async function replace(from: string, to: string): Promise<void> {
  for (let waited = 0; ; waited += 100) {
    try {
      await rename(from, to);
      return;
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (process.platform !== 'win32' || (code !== 'EPERM' && code !== 'EBUSY') || waited >= 2000)
        throw e;
      await new Promise((r) => setTimeout(r, 100));
    }
  }
}

const MESSAGES = {
  TAGS_FAILED: 'error.tags.failed',
  TAGS_UNSUPPORTED: 'error.tags.unsupported',
  TAGS_READONLY: 'error.tags.readonly',
  SECURITY_PATH: 'error.download.securityPath',
} as const;

export interface FfmpegTagWriterDeps {
  tools: Pick<ToolManager, 'resolve'>;
  userData: string;
}

export function createFfmpegTagWriter(deps: FfmpegTagWriterDeps): TagWriter {
  const fail = (code: keyof typeof MESSAGES): Result<never> => err(code, MESSAGES[code]);

  /** Runs ffmpeg or ffprobe in `dir`; stdout lines come back, stderr goes to the log. */
  async function run(
    exe: string,
    args: string[],
    dir: string,
    o: WriteOptions,
  ): Promise<Result<string[]>> {
    const out: string[] = [];
    const r = runTool(exe, args, {
      cwd: dir,
      env: toolEnv({ userData: deps.userData, tmpDir: dir, toolDirs: [] }),
      signal: o.signal,
      totalMs: o.timeoutMs,
      onLine: (line, stream) => {
        if (stream === 'out') out.push(line);
        else {
          logLine(basename(exe), line);
          o.onLog?.(line);
        }
      },
    });
    const { code, ending } = await r.done;
    if (ending !== 'exit') return { ok: false, error: ENDINGS[ending] };
    return code === 0 ? ok(out) : fail('TAGS_FAILED');
  }

  return {
    async write(path, tags, o) {
      const kind = taggable(path);
      if (!kind) return fail('TAGS_UNSUPPORTED');
      const f = FORMATS[kind];
      const real = await realpath(path).catch(() => null);
      const within = await realpath(o.within).catch(() => null);
      if (!real || !within || !isInside(real, within)) return fail('SECURITY_PATH');
      if (
        !(await access(real, constants.W_OK).then(
          () => true,
          () => false,
        ))
      )
        return fail('TAGS_READONLY');
      const fh = await open(real, 'r');
      const head = Buffer.alloc(12);
      try {
        await fh.read(head, 0, 12, 0);
      } finally {
        await fh.close();
      }
      if (!f.magic(head)) return fail('TAGS_UNSUPPORTED');

      const ffmpeg = await deps.tools.resolve('ffmpeg');
      const ffprobe = await deps.tools.resolve('ffprobe');
      if (!ffmpeg.ok) return ffmpeg;
      if (!ffprobe.ok) return ffprobe;
      const dir = dirname(real);
      const input = ['-protocol_whitelist', 'file', '-f', f.demuxer, '-i', real];

      const probed = await run(
        ffprobe.value,
        [
          '-v',
          'error',
          ...input.slice(0, 4),
          '-show_entries',
          'format_tags:stream_tags',
          '-select_streams',
          'a:0',
          '-of',
          'json',
          '-i',
          real,
        ],
        dir,
        o,
      );
      if (!probed.ok) return probed;
      let existing: Record<string, string>;
      try {
        const p = ProbeSchema.parse(JSON.parse(probed.value.join('\n')));
        existing = { ...p.format?.tags, ...p.streams?.[0]?.tags };
      } catch {
        return fail('TAGS_FAILED');
      }

      const id = randomUUID();
      const meta = join(dir, `.nusic-tmp-${id}.ffmeta`);
      const cover = join(dir, `.nusic-tmp-${id}.cover`);
      const tmp = join(dir, `.nusic-tmp-${id}-${basename(real)}`);
      const coverStream = tags.cover !== null && !f.pictureComment;
      try {
        await writeFile(meta, `${tagLines(kind, tags, existing).join('\n')}\n`, { mode: 0o600 });
        if (coverStream && tags.cover) await writeFile(cover, tags.cover.data, { mode: 0o600 });
        const args = [
          '-nostdin',
          '-hide_banner',
          '-loglevel',
          'error',
          ...input,
          '-protocol_whitelist',
          'file',
          '-f',
          'ffmetadata',
          '-i',
          meta,
          ...(coverStream && tags.cover
            ? [
                '-protocol_whitelist',
                'file',
                '-f',
                tags.cover.mime === 'image/png' ? 'png_pipe' : 'jpeg_pipe',
                '-i',
                cover,
              ]
            : []),
          '-map',
          '0:a:0',
          // A new cover replaces the pictures; with none, the file keeps its own.
          ...(coverStream ? ['-map', '2:v:0'] : f.pictureComment ? [] : ['-map', '0:v?']),
          '-c',
          'copy',
          '-map_metadata',
          '1',
          // Ogg keeps tags on the stream, and the stream's own would win over the global ones.
          ...(f.pictureComment ? ['-map_metadata:s:a:0', '1:g'] : []),
          ...(coverStream
            ? [
                '-disposition:v:0',
                'attached_pic',
                '-metadata:s:v:0',
                'title=Album cover',
                '-metadata:s:v:0',
                'comment=Cover (front)',
              ]
            : []),
          ...(kind === 'mp3'
            ? ['-id3v2_version', String(o.id3v2Version), '-write_id3v1', '0']
            : []),
          '-f',
          f.muxer,
          tmp,
        ];
        const r = await run(ffmpeg.value, args, dir, o);
        if (!r.ok) return r;
        await chmod(tmp, (await stat(real)).mode & 0o7777);
        await fsync(tmp);
        await replace(tmp, real);
        await fsync(dir);
        return ok(undefined);
      } finally {
        await Promise.all([meta, cover, tmp].map((p) => unlink(p).catch(() => undefined)));
      }
    },
  };
}
