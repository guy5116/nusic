// AcoustID for auto-tag (phase-4 §4.6, ADR-275): a file its tags can't name is fingerprinted by
// ffmpeg's `chromaprint` muxer, when the ffmpeg Nusic uses was built with it, and looked up at
// api.acoustid.org. No fpcalc and no new tool. ffmpeg opens the file the way analysis does
// (security.md threat 5); the lookup goes through the net client (services.md).
import { tmpdir } from 'node:os';
import { dirname } from 'node:path';
import { z } from 'zod';
import { ACOUSTID_KEY } from '../../shared/constants';
import type { AcoustidState } from '../../shared/tag-edit';
import { vet } from '../analysis/analyze';
import { runTool } from '../downloads/runner';
import type { NetClient } from '../net/client';
import { toolEnv } from '../tools/env';
import type { ToolManager } from '../tools/manager';

/** AcoustID asks for at most 3 requests a second (services.md). */
const SPACING_MS = 334;
/** The first two minutes are what AcoustID fingerprints. */
const FINGERPRINT_S = 120;
const RUN_MS = 60_000;
/** A match below this score is a guess, and auto-tag never guesses. */
const MIN_SCORE = 0.8;

const LookupSchema = z.object({
  status: z.literal('ok'),
  results: z
    .array(
      z.object({
        score: z.number(),
        recordings: z
          .array(
            z.object({
              title: z.string().max(1000).optional(),
              artists: z
                .array(z.object({ name: z.string().max(1000) }))
                .max(50)
                .optional(),
            }),
          )
          .max(100)
          .optional(),
      }),
    )
    .max(100),
});

/** The command line: forced demuxer, local files only, the first two minutes, base64 out. */
export function fingerprintArgs(demuxer: string, file: string): string[] {
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-protocol_whitelist',
    'file,pipe',
    '-f',
    demuxer,
    '-i',
    file,
    '-map',
    '0:a:0',
    '-t',
    String(FINGERPRINT_S),
    '-f',
    'chromaprint',
    '-fp_format',
    'base64',
    '-',
  ];
}

export function createAcoustid(deps: {
  tools: Pick<ToolManager, 'resolve'>;
  http: Pick<NetClient, 'json'>;
  userData: string;
  key?: string;
}) {
  const key = deps.key ?? ACOUSTID_KEY;
  const env = (): Record<string, string> =>
    toolEnv({ userData: deps.userData, tmpDir: tmpdir(), toolDirs: [] });
  /** Whether each ffmpeg binary has the muxer, by path: a tool update re-asks. */
  const muxer = new Map<string, Promise<boolean>>();
  let next = 0;

  /** Runs ffmpeg; its stdout lines, or null when it failed. */
  async function ffmpeg(exe: string, args: string[], cwd: string): Promise<string[] | null> {
    const out: string[] = [];
    const run = runTool(exe, args, {
      cwd,
      env: env(),
      signal: new AbortController().signal,
      background: true,
      totalMs: RUN_MS,
      onLine: (line, stream) => {
        if (stream === 'out') out.push(line);
      },
    });
    const { code, ending } = await run.done;
    return ending === 'exit' && code === 0 ? out : null;
  }

  async function status(): Promise<AcoustidState> {
    if (key === '') return 'no-key';
    const exe = await deps.tools.resolve('ffmpeg');
    if (!exe.ok) return 'no-ffmpeg';
    let has = muxer.get(exe.value);
    if (!has) {
      has = ffmpeg(exe.value, ['-nostdin', '-hide_banner', '-muxers'], tmpdir()).then(
        (lines) => lines?.some((l) => /^\s*\S+\s+chromaprint\s/.test(l)) ?? false,
      );
      muxer.set(exe.value, has);
    }
    return (await has) ? 'ready' : 'no-chromaprint';
  }

  async function identify(
    target: { path: string; root: string },
    durationMs: number | null,
  ): Promise<{ title: string; artists: string[] } | null> {
    if ((await status()) !== 'ready' || durationMs === null) return null;
    const exe = await deps.tools.resolve('ffmpeg');
    const file = await vet(target);
    if (!exe.ok || !file.ok) return null;
    const lines = await ffmpeg(
      exe.value,
      fingerprintArgs(file.value.demuxer, file.value.real),
      dirname(file.value.real),
    );
    const fp = lines?.join('').trim() ?? '';
    if (!/^[A-Za-z0-9_-]{16,20000}$/.test(fp)) return null;
    const wait = Math.max(0, next - Date.now());
    next = Date.now() + wait + SPACING_MS;
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    return lookUp(deps.http, key, fp, durationMs);
  }

  return { status, identify };
}

/** The song AcoustID names for a fingerprint: its best recording scoring at least 0.8. */
export async function lookUp(
  http: Pick<NetClient, 'json'>,
  key: string,
  fingerprint: string,
  durationMs: number,
): Promise<{ title: string; artists: string[] } | null> {
  const q = new URLSearchParams({
    format: 'json',
    client: key,
    meta: 'recordings',
    duration: String(Math.round(durationMs / 1000)),
    fingerprint,
  });
  const r = await http.json(
    { url: `https://api.acoustid.org/v2/lookup?${q.toString()}`, purpose: 'acoustid' },
    LookupSchema,
  );
  if (!r.ok) return null;
  const best = r.value.results
    .filter((x) => x.score >= MIN_SCORE)
    .toSorted((a, b) => b.score - a.score)
    .flatMap((x) => x.recordings ?? [])
    .find((x) => x.title && x.artists?.length);
  return best
    ? { title: best.title ?? '', artists: (best.artists ?? []).map((a) => a.name) }
    : null;
}
