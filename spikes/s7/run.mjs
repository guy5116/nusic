// Runs main.cjs once per allowlist and prints a summary table. Raw JSON goes to out/results.json.
// Usage (repo root): node spikes/s7/run.mjs
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const here = import.meta.dirname;
const electron = join(here, '../../node_modules/.bin/electron');
const E = (request, check) => ({ request, check });
const configs = {
  'nothing allowed': {},
  'engine check media (any type)': { engine: E([], ['media']) },
  'engine check media:audio': { engine: E([], ['media:audio']) },
  'engine check speaker-selection': { engine: E([], ['speaker-selection']) },
  'engine request speaker-selection': { engine: E(['speaker-selection'], []) },
  'engine check media:audio + speaker-selection': { engine: E([], ['media:audio', 'speaker-selection']) },
  'current app allowlist (guards.ts)': {
    engine: E(['speaker-selection'], ['media', 'speaker-selection']),
    ui: E(['local-fonts'], ['local-fonts']),
  },
  'ui request local-fonts': { ui: E(['local-fonts'], []) },
  'ui check local-fonts': { ui: E([], ['local-fonts']) },
  'proposed: engine check speaker-selection, ui check local-fonts': {
    engine: E([], ['speaker-selection']),
    ui: E([], ['local-fonts']),
  },
};

const results = {};
for (const [name, allow] of Object.entries(configs)) {
  const env = { ...process.env, ALLOW: JSON.stringify(allow), ROUTE: name.startsWith('proposed') ? '3' : '0' };
  delete env.ELECTRON_RUN_AS_NODE;
  const r = spawnSync(electron, [join(here, 'main.cjs')], { env, encoding: 'utf8', timeout: 60_000 });
  const line = r.stdout.split('\n').find((l) => l.startsWith('S7RESULT '));
  results[name] = line ? JSON.parse(line.slice(9)) : { error: r.stderr.slice(-2000) };
}
mkdirSync(join(here, 'out'), { recursive: true });
writeFileSync(join(here, 'out/results.json'), JSON.stringify(results, null, 2));

for (const [name, r] of Object.entries(results)) {
  if (r.error) { console.log(`\n## ${name}\nERROR ${r.error}`); continue; }
  const e = r.engine;
  const outs = Array.isArray(e.devices) ? e.devices.filter((d) => d.kind === 'audiooutput') : [];
  const seen = (kind) => [...new Set(r.log.filter((l) => l.kind === kind && l.mode)
    .map((l) => `${l.mode}:${l.permission}${l.mediaType ? ':' + l.mediaType : ''}${l.mediaTypes ? ':' + l.mediaTypes : ''}=${l.ok ? 'Y' : 'n'}`))];
  console.log(`\n## ${name}`);
  console.log(`engine outputs: ${outs.length} [${outs.map((d) => (d.id || '∅') + '/' + (d.label || '∅')).join(', ')}]`);
  console.log(`engine setSinkId target: element=${e.elementSinkTarget ?? 'no target'} ctx=${e.ctxSinkTarget ?? 'no target'} | default: element=${e.elementSinkDefault} ctx=${e.ctxSinkDefault}`);
  console.log(`engine getUserMedia audio=${e.getUserMediaAudio} video=${e.getUserMediaVideo}; permissions.query mic=${e.micPermission} speaker-selection=${e.speakerSelection}`);
  if (r.route3) for (const s of r.route3) console.log(`route: setSinkId(${s.set}) -> sinkId ${s.sinkId}; streams ${s.streams.join(' | ')}`);
  console.log(`ui fonts: no-gesture=${r.uiNoGesture.fonts} (state ${r.uiNoGesture.localFontsState}) gesture=${r.uiGesture.fonts}; ui getUserMedia=${r.uiNoGesture.getUserMediaAudio}; ui devices=${r.uiNoGesture.uiDevices}`);
  console.log(`engine saw: ${seen('engine').join(' ')}`);
  console.log(`ui saw:     ${seen('ui').join(' ')}`);
  const other = seen('null-wc').concat(seen('?'));
  if (other.length) console.log(`other:      ${other.join(' ')}`);
}
