// Prints the README tables from spikes/s3/out/results.json: npx tsx spikes/s3/report.ts [file]
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { mp3SeekModel } from './toc';

interface Row {
  target: number;
  reportedMs: number;
  errMs: number;
  ended: boolean;
  endCt: number;
  beeps: { k: number; errMs: number }[];
}
interface FileRes {
  duration: number;
  sequential: Row[];
  fresh: Row[];
  events: { ev: string; ct: number; dur: number }[];
  requests: { ev: string; method?: string; range?: string | null; status?: number; id: number }[];
}
const file = process.argv[2] ?? join(import.meta.dirname, 'out/results.json');
const r = JSON.parse(readFileSync(file, 'utf8')) as { seeks: Record<string, FileRes> } & Record<string, unknown>;
const f1 = (n: number): string => (Number.isFinite(n) ? n.toFixed(1) : '—');
const stats = (rows: Row[]): { max: number; mean: number; n: number } => {
  const e = rows.flatMap((x) => x.beeps.map((b) => Math.abs(b.errMs)));
  return { max: Math.max(...e), mean: e.reduce((a, b) => a + b, 0) / e.length, n: e.length };
};

console.log('| File | `duration` | Sequential: max / mean abs(err), ms | Fresh: max / mean abs(err), ms |');
console.log('|---|---|---|---|');
for (const [name, v] of Object.entries(r.seeks)) {
  const s = stats(v.sequential);
  const f = v.fresh.length ? stats(v.fresh) : null;
  console.log(
    `| ${name} | ${v.duration.toFixed(3)} | ${f1(s.max)} / ${f1(s.mean)} | ${f ? `${f1(f.max)} / ${f1(f.mean)}` : '—'} |`,
  );
}

console.log('\nPer target, err in ms (sequential / fresh):\n');
for (const [name, v] of Object.entries(r.seeks)) {
  const fresh = new Map(v.fresh.map((x) => [x.target, x]));
  const cells = v.sequential.map((x) => {
    const y = fresh.get(x.target);
    const c = (z: Row | undefined): string => (z ? (z.beeps.length ? f1(z.errMs) : 'no beep') : '');
    return `${String(+x.target.toFixed(2))}: ${c(x)}${y ? ` / ${c(y)}` : ''}`;
  });
  console.log(`- **${name}** — ${cells.join('; ')}`);
}

console.log('\nRequests per file (sequential pass): method Range → status\n');
for (const [name, v] of Object.entries(r.seeks)) {
  const sent = new Map<number, string>();
  const lines: string[] = [];
  for (const q of v.requests) {
    if (q.ev === 'send') sent.set(q.id, `${q.method ?? ''} ${q.range ?? '(none)'}`);
    else lines.push(`${sent.get(q.id) ?? '?'} → ${q.ev === 'done' ? String(q.status) : 'error'}`);
  }
  console.log(`- **${name}** (${String(lines.length)}): ${lines.join(', ')}`);
}

console.log('\nElement events:\n');
for (const [name, v] of Object.entries(r.seeks)) {
  const ev = v.events.filter((e) => e.ev !== 'seeked').map((e) => `${e.ev}@${e.ct.toFixed(2)} dur=${e.dur.toFixed(2)}`);
  console.log(`- **${name}**: ${ev.join(', ')}`);
}
console.log('\nMP3 TOC model (toc.ts) vs measured, sequential pass, ms:\n');
for (const [name, v] of Object.entries(r.seeks)) {
  if (!name.endsWith('.mp3')) continue;
  const m = mp3SeekModel(readFileSync(join(import.meta.dirname, 'out/fixtures', name)));
  if (!('errAt' in m) || m.kind !== 'Xing') continue; // CBR files carry "Info" and seek by byte scaling
  const res = v.sequential
    .filter((x) => x.target > 0 && x.beeps.length)
    .map((x) => [x.target, x.errMs, (m.errAt(x.target) ?? NaN) * 1000] as const);
  const d = res.map(([, a, b]) => a - b);
  console.log(`- **${name}** (${String(res.length)} targets): measured − model ∈ [${f1(Math.min(...d))}, ${f1(Math.max(...d))}]; measured ∈ [${f1(Math.min(...res.map((x) => x[1])))}, ${f1(Math.max(...res.map((x) => x[1])))}]`);
}
for (const k of ['netFetchFile', 'probe', 'cors', 'dRef', 'openFixtureFds']) console.log(`\n${k}:`, JSON.stringify(r[k], null, 1));
