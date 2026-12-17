// The matcher's golden set (testing.md §6).
//
//   npm run golden:record -- <playlist> --ytdlp <path> [--out <file>] [--hourly 240]
//     `[local]`, real network: each item's queries (matching.md §3, and Q1 without its hint) go
//     to YouTube through yt-dlp, as the app runs them (scrubbed env, no Deno), paced by the
//     app's rate budget. Only what the matcher reads is kept. Items get draft labels from the
//     matcher's own answer. Run again, it records only items not recorded yet; labels stay.
//   npm run golden:eval [-- <file>…]
//     Offline: replays tests/fixtures/golden/*.json through the matcher and reports auto-accept
//     precision and coverage on human-labeled items, with and without Q1's hint. Exits 1 below
//     phase-3 §3.2's bar (150 items, 98%, 95%).
//
// The playlist is any file the import view reads. --ytdlp names a yt-dlp executable: the app's
// managed one (<userData>/tools/yt-dlp/<version>/) is the pinned one (rule 9).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, extname, join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { RateBudget } from '../src/main/downloads/budget';
import { pagesByQuery, searchArgs } from '../src/main/downloads/candidates';
import { searchUrls } from '../src/main/downloads/runner';
import { detectMapping, itemsFromTable, runParseJob } from '../src/main/import/formats';
import { normalize } from '../src/main/library/text';
import { toolEnv } from '../src/main/tools/env';
import type { ImportItem } from '../src/shared/playlist-import';
import { writeFileAtomic } from '../src/main/util/atomic';
import {
  BAR,
  draftLabel,
  evaluate,
  goldenQueries,
  GoldenSchema,
  keep,
  passes,
  type Golden,
  type Score,
} from './lib/golden';

const DIR = join(import.meta.dirname, '../tests/fixtures/golden');
const [mode, ...rest] = process.argv.slice(2);

/** The playlist's entries, without their file paths or links: those are never committed. */
async function items(file: string): Promise<ImportItem[]> {
  const r = await runParseJob({ path: file });
  if (!r.ok) throw new Error(`${file}: ${r.error}`);
  const p = r.value;
  let all: ImportItem[];
  if (p.format !== 'csv') all = p.lists.flatMap((l) => l.items);
  else {
    const mapping = detectMapping(p.table.header);
    if (!mapping) throw new Error(`${file}: no title and artist columns this script recognizes`);
    all = itemsFromTable(p.table, mapping);
  }
  return all.map((i) => ({ ...i, location: null }));
}

async function record(): Promise<void> {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      ytdlp: { type: 'string', default: process.env.NUSIC_YTDLP ?? '' },
      out: { type: 'string' },
      hourly: { type: 'string', default: '240' },
    },
  });
  const [file] = positionals;
  if (!file || !values.ytdlp || !existsSync(values.ytdlp))
    throw new Error('usage: golden:record -- <playlist> --ytdlp <path to yt-dlp> [--out <file>]');
  const out = resolve(values.out ?? join(DIR, `${basename(file, extname(file))}.json`));
  const version = execFileSync(values.ytdlp, ['--version'], { encoding: 'utf8' }).trim();
  const golden: Golden = existsSync(out)
    ? GoldenSchema.parse(JSON.parse(readFileSync(out, 'utf8')))
    : { version: 1, ytdlp: version, recordedAt: Date.now(), source: basename(file), items: [] };
  const done = new Set(golden.items.map((g) => JSON.stringify(g.item)));
  const todo = (await items(file)).filter((i) => !done.has(JSON.stringify(i)));
  const hourly = Number(values.hourly);
  // The app's own pacing for YouTube (phase-2 §2.3): a burst, then an even spread over the hour.
  const budget = new RateBudget({ hourly: () => hourly });
  const home = mkdtempSync(join(tmpdir(), 'nusic-golden-'));
  console.log(`${String(todo.length)} items to record with yt-dlp ${version}, ${String(hourly)}/h`);
  try {
    for (const [n, item] of todo.entries()) {
      const queries = goldenQueries(item);
      for (let i = 0; i < queries.length; i++)
        while (!budget.take('youtube'))
          await new Promise((r) => setTimeout(r, budget.tokenWait('youtube')));
      const cwd = join(home, 'staging');
      mkdirSync(cwd, { recursive: true });
      const r = await searchUrls(
        values.ytdlp,
        searchArgs({ cacheDir: join(home, 'cache') }, queries),
        {
          cwd,
          env: toolEnv({ userData: home, tmpDir: cwd, toolDirs: [] }),
          signal: AbortSignal.timeout(120_000),
        },
      );
      if (!r.ok) {
        // A bot check or 429 ends the run; what is recorded stays, and the next run resumes.
        console.error(`stopped at item ${String(n + 1)}: ${r.error.code}`);
        break;
      }
      budget.succeeded('youtube');
      const by = pagesByQuery(r.value);
      const lost = queries.filter((q) => !by.has(normalize(q)));
      if (lost.length > 0) {
        // A target that failed isn't "no results": stop, and the next run asks again.
        console.error(`stopped at item ${String(n + 1)}: no answer for ${lost.join(' | ')}`);
        break;
      }
      const pages = Object.fromEntries(
        queries.map((q) => [q, (by.get(normalize(q)) ?? []).map(keep)]),
      );
      const g = { item, pages, label: null, labeledBy: 'draft' as const };
      golden.items.push({ ...g, label: await draftLabel(g) });
      mkdirSync(DIR, { recursive: true });
      await writeFileAtomic(out, `${JSON.stringify(golden, null, 1)}\n`);
      console.log(
        `${String(n + 1)}/${String(todo.length)} ${item.artists.join(', ')} - ${item.title}`,
      );
    }
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
  const drafts = golden.items.filter((g) => g.labeledBy === 'draft').length;
  console.log(`${out}: ${String(golden.items.length)} items, ${String(drafts)} draft labels`);
}

const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
const line = (s: Score): string =>
  `precision ${pct(s.precision)} (${String(s.autoRight)}/${String(s.auto)} auto right), ` +
  `coverage ${pct(s.coverage)} (${String(s.offered)}/${String(s.findable)} offered)`;

async function evalAll(): Promise<void> {
  const files = rest.length
    ? rest
    : existsSync(DIR)
      ? readdirSync(DIR)
          .filter((f) => f.endsWith('.json'))
          .map((f) => join(DIR, f))
      : [];
  const all = files.flatMap((f) => GoldenSchema.parse(JSON.parse(readFileSync(f, 'utf8'))).items);
  const drafts = all.filter((g) => g.labeledBy === 'draft').length;
  const hinted = await evaluate(all);
  const plain = await evaluate(all, false);
  console.log(
    `${String(all.length)} items in ${String(files.length)} files; ` +
      `${String(hinted.labeled)} human-labeled, ${String(drafts)} drafts (not counted)`,
  );
  console.log(`with Q1's hint:    ${line(hinted)}`);
  console.log(`without the hint:  ${line(plain)}`);
  const ok = passes(hinted);
  console.log(
    ok
      ? 'passes'
      : `below the bar: ${String(BAR.labeled)} labeled, ` +
          `${pct(BAR.precision)} precision, ${pct(BAR.coverage)} coverage`,
  );
  process.exitCode = ok ? 0 : 1;
}

if (mode === 'record') await record();
else if (mode === 'eval') await evalAll();
else throw new Error('usage: golden.ts record|eval');
