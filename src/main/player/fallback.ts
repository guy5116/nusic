// Fallback playback (phase-4 §4.4): files Chromium can't decode (ALAC, WMA, APE, WavPack, AIFF)
// play from a transcode ffmpeg makes on first play into the app cache: lossless sources become
// FLAC, lossy ones Opus. `nusic-media://track/<id>` serves the transcode in the file's place, so
// both decks (the element and a BufferDeck's fetch) play it unchanged. Originals are only read.
//
// ffmpeg runs through the downloads runner like the analyzer (security.md threat 5, ADR-230):
// the file's real path must be inside its root and its first bytes must fit its extension before
// ffmpeg is resolved; ffmpeg gets -nostdin, -protocol_whitelist file,pipe, the demuxer for the
// extension and -map 0:a:0, so cover art is never decoded. The cache is LRU-capped (ADR-255, ADR-256).
import { mkdir, readdir, rename, rm, stat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { err, ok, type Result } from '../../shared/result';
import { fallbackOf } from '../../shared/scanner-protocol';
import { vet } from '../analysis/analyze';
import { ENDINGS, logLine, runTool } from '../downloads/runner';
import type { MediaTarget } from '../security/media-protocol';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';
import { logger } from '../util/logger';

const log = logger('fallback');

/** No progress line for this long and ffmpeg has hung. */
const STALL_MS = 60_000;
/** ffmpeg's last stderr lines, kept for the log when it fails. */
const KEPT = 5;
/** A transcode still being written ends in this; the cache never serves or counts it. */
const PART = '.part';

/**
 * The whole ffmpeg command line for one transcode (tests check the threat-5 flags). Progress goes
 * to stdout every second, so a stalled run can be told from a slow one.
 */
export function transcodeArgs(
  demuxer: string,
  input: string,
  to: 'flac' | 'opus',
  out: string,
): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-nostats',
    '-loglevel',
    'error',
    '-progress',
    'pipe:1',
    '-stats_period',
    '1',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-i',
    input,
    '-map',
    '0:a:0', // never the cover art stream: no image is decoded
    '-map_metadata',
    '-1', // tags come from the library, not the cache
    ...(to === 'flac'
      ? ['-c:a', 'flac', '-f', 'flac']
      : ['-c:a', 'libopus', '-b:a', '160k', '-f', 'ogg']),
    '-y',
    out,
  ];
}

export interface FallbackDeps {
  /** userData/cache/fallback. */
  dir: string;
  userData: string;
  tools: Pick<ToolManager, 'resolve'>;
  /** The cache's size limit in bytes (`playback.fallbackCacheMb`). */
  capBytes(): number;
  /** The codec the scanner read for a track: ALAC hides in `.m4a`. */
  codec(trackId: number): string | null;
}

export interface Fallback {
  /** What `nusic-media://track/<id>` serves: the file itself, or its transcode, made now if need be. */
  serve(trackId: number, target: MediaTarget): Promise<MediaTarget | null>;
  /** Why the last play of a track in a fallback format failed: a notice key, or null. */
  reason(trackId: number): string | null;
  /** Stops transcodes in progress (quit). */
  stop(): void;
}

export function createFallback(deps: FallbackDeps): Fallback {
  const { dir } = deps;
  const making = new Map<string, Promise<Result<void>>>();
  const failed = new Map<number, string>();
  const quit = new AbortController();
  // Left by a crash or a quit mid-transcode: never served, so they only take space.
  const swept = mkdir(dir, { recursive: true })
    .then(() => readdir(dir))
    .then((names) =>
      Promise.all(
        names.filter((n) => n.endsWith(PART)).map((n) => rm(join(dir, n), { force: true })),
      ),
    )
    .catch(() => undefined);

  const transcode = async (target: MediaTarget, to: 'flac' | 'opus', file: string) => {
    await swept;
    const vetted = await vet(target);
    if (!vetted.ok) return vetted;
    const ffmpeg = await deps.tools.resolve('ffmpeg');
    if (!ffmpeg.ok) return ffmpeg;
    const part = file + PART;
    const kept: string[] = [];
    const run = runTool(
      ffmpeg.value,
      transcodeArgs(vetted.value.demuxer, vetted.value.real, to, part),
      {
        cwd: dir,
        env: toolEnv({ userData: deps.userData, tmpDir: tmpdir(), toolDirs: [] }),
        signal: quit.signal,
        totalMs: 30 * 60_000,
        onLine: (line, stream) => {
          run.arm(STALL_MS);
          if (stream === 'err') {
            kept.push(line);
            if (kept.length > KEPT) kept.shift();
          }
        },
      },
    );
    run.arm(STALL_MS);
    const { code, ending } = await run.done;
    if (ending !== 'exit' || code !== 0) {
      for (const l of kept) logLine(basename(ffmpeg.value), l);
      await rm(part, { force: true });
      return ending !== 'exit'
        ? { ok: false as const, error: ENDINGS[ending] }
        : err('PLAYBACK_TRANSCODE', 'notice.player.transcodeFailed');
    }
    await rename(part, file);
    await evict(file);
    return ok(undefined);
  };

  /** Least recently played first, until the cache fits; never `keep` or a transcode in progress. */
  const evict = async (keep: string): Promise<void> => {
    const files = await Promise.all(
      (await readdir(dir))
        .filter((n) => !n.endsWith(PART) && join(dir, n) !== keep)
        .map(async (n) => {
          const st = await stat(join(dir, n)).catch(() => null);
          return { path: join(dir, n), size: st?.size ?? 0, used: st?.mtimeMs ?? 0 };
        }),
    );
    let total = files.reduce((n, f) => n + f.size, (await stat(keep)).size);
    for (const f of files.sort((a, b) => a.used - b.used)) {
      if (total <= deps.capBytes()) break;
      // ponytail: a file still being served is skipped on Windows (busy) and freed next time.
      if (
        await rm(f.path).then(
          () => true,
          () => false,
        )
      )
        total -= f.size;
    }
  };

  return {
    async serve(trackId, target) {
      const to = fallbackOf(target.path, deps.codec(trackId));
      if (!to) return target;
      const st = await stat(target.path).catch(() => null);
      if (!st) return null;
      // A changed file is a new key; the old transcode ages out of the cache.
      const file = join(
        dir,
        `${String(trackId)}-${String(st.size)}-${String(Math.floor(st.mtimeMs))}.${to}`,
      );
      const now = new Date();
      // Played again: the most recently used, for eviction.
      if (
        await utimes(file, now, now).then(
          () => true,
          () => false,
        )
      ) {
        failed.delete(trackId);
        return { path: file, root: dir };
      }
      let p = making.get(file);
      if (!p) {
        p = transcode(target, to, file).finally(() => making.delete(file));
        making.set(file, p);
      }
      const r = await p.catch((e: unknown): Result<void> => {
        log.warn('transcode failed', e);
        return err('PLAYBACK_TRANSCODE', 'notice.player.transcodeFailed');
      });
      if (r.ok) {
        failed.delete(trackId);
        return { path: file, root: dir };
      }
      failed.set(
        trackId,
        r.error.code.startsWith('TOOL_')
          ? 'notice.player.needsFfmpeg'
          : 'notice.player.transcodeFailed',
      );
      return null;
    },
    reason: (trackId) => failed.get(trackId) ?? null,
    stop: () => {
      quit.abort();
    },
  };
}
