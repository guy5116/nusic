// `npm run test:net` (opt-in, real network): the candidate search contract (ytdlp-runner.md §1,
// ADR-012, rule 9) against a freshly installed yt-dlp, and Find music's five queries, the
// `[local]` criterion of phase 2 (ADR-144). Metadata only: no audio is fetched (rule 10).
// NUSIC_RECORD_YTDLP=1 refreshes the fake yt-dlp's ok.search with the fields parseSearch reads
// (ADR-100): never the raw output.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { findQueries, pagesByQuery, rank, searchArgs } from '../../src/main/downloads/candidates';
import { normalize } from '../../src/main/library/text';
import { searchUrls } from '../../src/main/downloads/runner';
import { createNetClient } from '../../src/main/net/client';
import { toolEnv } from '../../src/main/tools/env';
import { ToolManager } from '../../src/main/tools/manager';
import { transport } from './transport';

/** Find music's two pages, by their queries (ADR-140). */
const splitPages = (pages: readonly unknown[], query: string) => {
  const by = pagesByQuery(pages);
  const [h = '', p = ''] = findQueries(query);
  return { hinted: by.get(normalize(h)) ?? [], plain: by.get(normalize(p)) ?? [] };
};

const WORKER = fileURLToPath(new URL('../../src/main/tools/tree.ts', import.meta.url));
const SCENARIOS = fileURLToPath(new URL('../fixtures/fake-tools/scenarios', import.meta.url));

const userData = mkdtempSync(join(tmpdir(), 'nusic-net-find-'));
const manager = new ToolManager({
  userData,
  http: createNetClient({ transport, isOffline: () => false }),
  isOffline: () => false,
  options: () => ({ channel: 'stable', ffmpegBuild: 'yt-dlp', autoUpdate: false, paths: {} }),
  confirm: () => Promise.resolve(true),
  notify: () => undefined,
  changed: () => undefined,
  workerFile: WORKER,
  display: (p) => p,
});
let exe = '';

// The installed yt-dlp is about 100 MB: leave nothing behind.
afterAll(() => {
  rmSync(userData, { recursive: true, force: true });
});

beforeAll(async () => {
  await manager.start();
  expect(await manager.install('yt-dlp')).toEqual({ ok: true, value: undefined });
  const r = await manager.resolve('yt-dlp');
  if (!r.ok) throw new Error(r.error.code);
  exe = r.value;
}, 600_000);

/** Find music's search, as the service runs it: no Deno, the scrubbed env, one process. */
async function search(query: string): Promise<unknown[]> {
  const tmp = join(userData, 'staging', 'search');
  mkdirSync(tmp, { recursive: true });
  const args = searchArgs({ cacheDir: join(userData, 'cache', 'yt-dlp') }, findQueries(query));
  const t0 = performance.now();
  const r = await searchUrls(exe, args, {
    cwd: tmp,
    env: toolEnv({ userData, tmpDir: tmp, toolDirs: [] }),
    signal: new AbortController().signal,
  });
  console.log(`search "${query}": ${(performance.now() - t0).toFixed(0)} ms`);
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

/** The fields EntrySchema reads, and each page's query. */
const FIELDS = [
  'id',
  'title',
  'description',
  'duration',
  'channel',
  'channel_id',
  'channel_is_verified',
  'live_status',
] as const;
const kept = (page: unknown): unknown => {
  const p = page as { id: string; entries: Record<string, unknown>[] };
  return {
    id: p.id,
    entries: p.entries.map((e) => ({
      ...Object.fromEntries(FIELDS.filter((f) => f in e).map((f) => [f, e[f]])),
      thumbnails: (e.thumbnails as { url: string; width?: number }[] | undefined)?.map((t) => ({
        url: t.url,
        width: t.width,
      })),
    })),
  };
};

it('a search returns rich entries, and the hinted one finds art tracks', async () => {
  const pages = await search('daft punk get lucky');
  expect(pages).toHaveLength(2);
  const entries = pages.flatMap((p) => (p as { entries: Record<string, unknown>[] }).entries);
  expect(entries.length).toBeGreaterThanOrEqual(15);
  // ADR-012: every entry carries these (80/80 in spike S4).
  for (const e of entries)
    expect(
      [typeof e.id, typeof e.title, typeof e.duration, typeof e.channel],
      JSON.stringify(e.id),
    ).toEqual(['string', 'string', 'number', 'string']);
  const { hinted, plain } = splitPages(pages, 'daft punk get lucky');
  expect(hinted.length + plain.length).toBe(entries.length);
  expect(hinted.some((f) => f.artTrack)).toBe(true);
  const top = rank('daft punk get lucky', hinted, plain)[0];
  expect(top).toMatchObject({ artTrack: true, variant: false });
  expect(top?.artists).toContain('Daft Punk');

  if (process.env.NUSIC_RECORD_YTDLP)
    writeFileSync(
      join(SCENARIOS, 'ok.search'),
      [
        '# Captured from yt-dlp 2026.12.12: ytsearch10 for "daft punk get lucky", hinted and plain',
        // (ADR-144). Only the fields parseSearch reads are kept.
        ...pages.map((p) => `out ${JSON.stringify(kept(p))}`),
        'exit 0',
        '',
      ].join('\n'),
    );
});

// Phase 2's `[local]` criterion: "Find music returns sensible results for five queries". The
// assertions catch a broken search; whether the results are sensible is read from the log.
it.each([
  'bohemian rhapsody',
  'radiohead',
  'kind of blue miles davis',
  'YOASOBI アイドル',
  'daft punk get lucky live',
])('Find music: "%s"', { timeout: 120_000 }, async (query) => {
  const { hinted, plain } = splitPages(await search(query), query);
  const ranked = rank(query, hinted, plain);
  expect(ranked.length).toBeGreaterThanOrEqual(10);
  console.log(
    ranked
      .slice(0, 8)
      .map(
        (c, i) =>
          `  ${String(i + 1)}. ${c.artTrack ? 'song ' : 'video'}${c.variant ? ' (variant)' : ''} ` +
          `${c.title} — ${(c.artTrack ? c.artists : [c.channel]).join(', ')} ` +
          `[${String(c.durationS)} s]`,
      )
      .join('\n'),
  );
});
