// Runs main.cjs per scenario and prints a summary. Raw JSON goes to out/results.json.
// Usage (repo root): node spikes/s1/run.mjs [scenario ...]
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const electron = join(here, '../../node_modules/.bin/electron');
const all = [
  ['element', {}],
  ['element (shown)', { SCENARIO: 'element', SHOW: '1' }],
  ['element, artwork nusic-media://', { SCENARIO: 'element', ART: 'media' }],
  ['element, artwork blob:', { SCENARIO: 'element', ART: 'blob' }],
  ['element-webaudio', {}],
  ['buffer', {}],
  ['buffer+muted-element', {}],
  ['buffer+vol0-element', {}],
  ['buffer+silent-element', {}],
  ['buffer+anchor-webaudio', {}],
  ['buffer+anchor-webaudio, paused 120 s', { SCENARIO: 'buffer+anchor-webaudio', PAUSE_WAIT: '120000' }],
  ['metadata-only', {}],
];
const pick = process.argv.slice(2);
const runs = pick.length ? all.filter(([n]) => pick.includes(n)) : all;

mkdirSync(join(here, 'out'), { recursive: true });
const results = {};
for (const [name, extra] of runs) {
  const env = { ...process.env, SCENARIO: name, ART: 'data', ...extra };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron, [join(here, 'main.cjs')], { env, encoding: 'utf8', timeout: 240_000 });
  const line = r.stdout.split('\n').find((l) => l.startsWith('S1RESULT '));
  results[name] = line ? JSON.parse(line.slice(9)) : { error: r.stderr.slice(-2000) };
}
mkdirSync(join(here, 'out'), { recursive: true });
writeFileSync(join(here, 'out', pick.length ? 'results-partial.json' : 'results.json'), JSON.stringify(results, null, 2));

for (const [name, r] of Object.entries(results)) {
  console.log(`\n## ${name}`);
  if (r.error || !r.names) { console.log(`ERROR ${r.error}`); continue; }
  if (!r.names.length) { console.log(`no MPRIS name on the bus (setup ${JSON.stringify(r.setup)})`); continue; }
  const p = r.player, m = p.Metadata ?? {};
  console.log(`name ${r.names[0].replace(String(r.pid), '<pid>')}  Identity=${r.root.Identity}  DesktopEntry=${r.root.DesktopEntry ?? '(absent)'}`);
  console.log(`status=${p.PlaybackStatus} title=${m['xesam:title']} artist=${m['xesam:artist']} album=${m['xesam:album']} art=${m['mpris:artUrl'] ?? '(none)'} length=${m['mpris:length']} pos=${p.Position}`);
  console.log(`Shuffle=${p.Shuffle ?? '(absent)'} LoopStatus=${p.LoopStatus ?? '(absent)'} Volume=${p.Volume} Rate=${p.Rate}; writes: ${Object.entries(r.writes).map(([k, w]) => `${k}:${w.ok ? 'no error' : w.err}->${w.after ?? 'absent'}`).join(' ')}`);
  console.log(`paused ${r.pausedAfter3s.waitedMs / 1000} s: still on bus=${r.pausedAfter3s.names.length > 0} status=${r.pausedAfter3s.status}`);
  for (const c of r.calls) console.log(`  ${c.method.slice(0, 40).padEnd(40)} -> ${c.ok ? '' : 'ERR ' + c.err + ' '}actions=[${c.actions}] status=${c.status} title=${c.title ?? ''}`);
}
