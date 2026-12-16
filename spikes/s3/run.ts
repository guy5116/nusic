// Spike S3 runner: npx tsx spikes/s3/gen.ts && npx tsx spikes/s3/run.ts [--only <regex>]
// Launches the built app (out/) with NUSIC_FIXTURE_DIR=spikes/s3/out/fixtures, logs every
// nusic-media request main sees, probes HEAD/Range/416 from the engine origin, then measures seek
// accuracy per file. Writes spikes/s3/out/results.json and prints the tables used in README.md.
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { _electron, type ElectronApplication, type Page } from '@playwright/test';
import { engineWindow } from '../../tests/e2e/launch';

const { values } = parseArgs({
  options: { only: { type: 'string' }, sweep: { type: 'string' }, rec: { type: 'string' } },
});
// --sweep a:b:step replaces the target list (e.g. 0.25:9:0.5) to map error against position.
const sweep = values.sweep?.split(':').map(Number);
const dir = join(import.meta.dirname, 'out/fixtures');
const files = readdirSync(dir)
  .filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f))
  .sort(); // same order as src/main/dev-fixtures.ts
const urlOf = (f: string): string => `nusic-media://track/${String(files.indexOf(f) + 1)}`;
const burstFreq = (k: number): number => 400 + 40 * (k % 90); // as in gen.ts
const REC = Number(values.rec ?? 2.4); // seconds recorded after each seek
const THR = 0.15; // onset threshold on the 5 kHz low-passed signal (bursts are 0.4, clicks 0.8)

type Meta = [playbackTime: number, currentTime: number, paused: number];
interface Seg {
  t: number | null;
  seekedCt: number;
  ended: boolean;
  endCt: number;
  duration: number;
  meta: Meta[];
  pcm: string;
}
interface Beep {
  k: number;
  D: number;
  errMs: number;
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? NaN) + (s[m] ?? NaN)) / 2;
};

function goertzel(x: Float32Array, from: number, len: number, f: number, sr: number): number {
  const w = (2 * Math.PI * f) / sr;
  const c = 2 * Math.cos(w);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < from + len && i < x.length; i++) {
    const s0 = (x[i] ?? 0) + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}

/**
 * D = (element currentTime when a burst onset reaches Web Audio) − (the burst's true position).
 * D minus the same quantity for the WAV reference is how far currentTime is ahead of the audio.
 */
function analyze(seg: Seg, long: boolean, sr: number, dRef: number) {
  const b = Buffer.from(seg.pcm, 'base64');
  const x = new Float32Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
  const block = x.length / seg.meta.length;
  const playing = seg.meta.flatMap((m, j) => (m[2] ? [] : [j]));
  const j0 = playing[0] ?? 0;
  const steady = playing.filter((j) => j >= j0 + 10);
  const offs = steady.map((j) => (seg.meta[j]?.[1] ?? NaN) - (seg.meta[j]?.[0] ?? NaN));
  const offset = median(offs);
  const sorted = [...offs].sort((a, b) => a - b);
  const jitterMs = ((sorted[Math.floor(sorted.length * 0.9)] ?? 0) - (sorted[Math.floor(sorted.length * 0.1)] ?? 0)) * 1000;
  const beeps: Beep[] = [];
  let lastAbove = -Infinity;
  for (let i = j0 * block; i < x.length; i++) {
    if (Math.abs(x[i] ?? 0) <= THR) continue;
    const isOnset = i - lastAbove > 0.3 * sr && i + 0.05 * sr < x.length;
    lastAbove = i;
    if (!isOnset) continue;
    const j = Math.floor(i / block);
    const eOn = (seg.meta[j]?.[0] ?? NaN) + (i % block) / sr + offset;
    // Audio starts at element time seekedCt. An "onset" in the first 120 ms may be a burst cut in
    // half, or (MP3) muted by the bit reservoir: the first frame after a seek decodes to silence.
    if (eOn - seg.seekedCt < 0.12) continue;
    let k: number;
    if (long) {
      let best = 0;
      let bestP = -1;
      for (let m = 0; m < 90; m++) {
        const p = goertzel(x, i + Math.round(0.005 * sr), Math.round(0.04 * sr), burstFreq(m), sr);
        if (p > bestP) [best, bestP] = [m, p];
      }
      k = best + 90 * Math.round((eOn - dRef - best) / 90);
    } else k = Math.round(eOn - dRef);
    beeps.push({ k, D: eOn - k, errMs: (eOn - k - dRef) * 1000 });
  }
  const errMs = median(beeps.map((b) => b.errMs));
  const target = seg.t ?? 0;
  return {
    target,
    seekedCt: seg.seekedCt,
    reportedMs: (seg.seekedCt - target) * 1000, // currentTime after 'seeked' minus the request
    errMs, // currentTime minus audible position, while playing after the seek
    landingMs: (seg.seekedCt - target) * 1000 - errMs, // audible position minus the request
    jitterMs,
    ended: seg.ended,
    endCt: seg.endCt,
    beeps,
    clock: seg.meta.map((m) => [+(m[0]).toFixed(5), +m[1].toFixed(5), m[2]]), // [playbackTime, currentTime, paused]
  };
}

async function requestLog(app: ElectronApplication): Promise<unknown[]> {
  return app.evaluate(() => (globalThis as unknown as { __s3log: unknown[] }).__s3log.splice(0));
}

/**
 * Snapshot the current build (out/ may be rebuilt by others, or be a release-flavor build that
 * ignores NUSIC_FIXTURE_DIR) and patch only the flavor and the fixture resolver of main. The
 * nusic-media handler, CSP, windows and engine bundle are exactly what was built.
 */
function prepareApp(): string {
  const repo = join(import.meta.dirname, '../..');
  const root = join(import.meta.dirname, 'out/app');
  rmSync(root, { recursive: true, force: true });
  cpSync(join(repo, 'out'), join(root, 'out'), { recursive: true });
  for (const d of ['src', 'resources']) symlinkSync(join(repo, d), join(root, d)); // migrations, licenses
  const main = join(root, 'out/main/index.js');
  let js = readFileSync(main, 'utf8').replace(/var FLAVOR = "release";/, 'var FLAVOR = "dev";');
  js = js.replace(
    /function mediaResolver\(\) \{\n\tprocess\.env\.NUSIC_FIXTURE_DIR;\n\treturn \(\) => null;\n\}/,
    `function mediaResolver() {
	const dir = process.env.NUSIC_FIXTURE_DIR;
	if (!dir) return () => null;
	const fs = process.getBuiltinModule("node:fs");
	const path = process.getBuiltinModule("node:path");
	let files;
	return (kind, id) => {
		if (kind !== "track" || !/^\\d+$/.test(id)) return null;
		files ??= fs.readdirSync(dir).filter((f) => /\\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f)).sort();
		const file = files[Number(id) - 1];
		return file ? { path: path.join(dir, file), root: dir } : null;
	};
}`,
  );
  if (js.includes('var FLAVOR = "release"') || /\tprocess\.env\.NUSIC_FIXTURE_DIR;\n\treturn/.test(js))
    throw new Error('could not patch the main bundle; inspect out/main/index.js');
  writeFileSync(main, js);
  return main;
}

const inherited = { ...process.env } as Record<string, string>;
delete inherited.ELECTRON_RENDERER_URL;
delete inherited.ELECTRON_RUN_AS_NODE;
const app = await _electron.launch({
  args: [prepareApp()],
  env: { ...inherited, NUSIC_USER_DATA: mkdtempSync(join(tmpdir(), 'nusic-s3-')), NUSIC_FIXTURE_DIR: dir },
  chromiumSandbox: true,
});
const results: Record<string, unknown> = {};
try {
  const appLog: string[] = [];
  app.process().stdout?.on('data', (d) => appLog.push(String(d)));
  app.process().stderr?.on('data', (d) => appLog.push(String(d)));
  process.on('exit', () => writeFileSync(join(import.meta.dirname, 'out/app.log'), appLog.join('')));
  const engine: Page = await engineWindow(app);
  engine.on('crash', () => console.log('engine crashed'));
  engine.on('close', () => console.log('engine closed'));
  const consoleLines: string[] = [];
  engine.on('console', (m) => consoleLines.push(`${m.type()}: ${m.text()}`));
  await app.evaluate(({ session }) => {
    const g = globalThis as unknown as { __s3log: Record<string, unknown>[] };
    g.__s3log = [];
    const filter = { urls: ['nusic-media://*/*'] };
    session.defaultSession.webRequest.onBeforeSendHeaders(filter, (d, cb) => {
      g.__s3log.push({ id: d.id, ev: 'send', method: d.method, url: d.url, range: d.requestHeaders.Range ?? null, origin: d.requestHeaders.Origin ?? null });
      cb({});
    });
    session.defaultSession.webRequest.onCompleted(filter, (d) => {
      // no named helpers in here: tsx would wrap them in __name(), which main does not have
      const h: Record<string, string | null> = {};
      for (const [n, v] of Object.entries(d.responseHeaders ?? {})) h[n.toLowerCase()] = v[0] ?? null;
      g.__s3log.push({ id: d.id, ev: 'done', status: d.statusCode, range: h['content-range'] ?? null, length: h['content-length'] ?? null, acao: h['access-control-allow-origin'] ?? null });
    });
    session.defaultSession.webRequest.onErrorOccurred(filter, (d) => {
      g.__s3log.push({ id: d.id, ev: 'error', error: d.error });
    });
  });
  await engine.evaluate(readFileSync(join(import.meta.dirname, 'page.js'), 'utf8'));
  const sr = await engine.evaluate('__s3.sampleRate()');

  // 1. net.fetch('file://…') and Range (architecture.md §3 claim).
  const nf = join(dir, 'clicks-cbr.mp3');
  results.netFetchFile = {
    responses: await app.evaluate(async ({ net }, u) => {
      const out: Record<string, unknown>[] = [];
      for (const range of ['bytes=100-199', 'bytes=-500', 'bytes=999999-']) {
        try {
          const res = await net.fetch(u, { headers: { Range: range } });
          const body = new Uint8Array(await res.arrayBuffer());
          out.push({ range, status: res.status, contentRange: res.headers.get('content-range'), bytes: body.byteLength, head: Array.from(body.subarray(0, 6)) });
        } catch (e) {
          out.push({ range, error: String(e) });
        }
      }
      return out;
    }, pathToFileURL(nf).href),
    fileAt100: Array.from(readFileSync(nf).subarray(100, 106)),
  };

  // 2. HEAD / Range / 416 from the engine origin.
  const probeFile = 'clicks-cbr.mp3';
  const size = readFileSync(join(dir, probeFile)).length;
  results.probe = {
    file: probeFile,
    size,
    cases: await engine.evaluate(
      ([u, s]) =>
        (window as unknown as { __s3: { probe: (u: string, c: unknown[]) => Promise<unknown> } }).__s3.probe(u, [
          ['GET', {}],
          ['HEAD', { method: 'HEAD' }],
          ['HEAD + Range 0-99', { method: 'HEAD', headers: { Range: 'bytes=0-99' } }],
          ['Range 0-99', { headers: { Range: 'bytes=0-99' } }],
          ['Range -500', { headers: { Range: 'bytes=-500' } }],
          ['Range 0-(past end)', { headers: { Range: `bytes=0-${String(s * 2)}` } }],
          ['Range size- (unsatisfiable)', { headers: { Range: `bytes=${String(s)}-` } }],
          ['Range 500-100 (reversed)', { headers: { Range: 'bytes=500-100' } }],
          ['Range 0-1,5-6 (multi)', { headers: { Range: 'bytes=0-1,5-6' } }],
        ]),
      [urlOf(probeFile), size] as const,
    ),
    missing: await engine.evaluate(
      (u) =>
        (window as unknown as { __s3: { probe: (u: string, c: unknown[]) => Promise<unknown> } }).__s3.probe(u, [['GET', {}]]),
      'nusic-media://track/9999',
    ),
  };
  results.probeRequests = await requestLog(app);

  // 3. CORS: what Web Audio sees with and without crossOrigin.
  const cors: Record<string, number> = {};
  for (const co of [false, true]) {
    await engine.evaluate(`__s3.open(${JSON.stringify(urlOf('long.wav'))}, ${String(co)})`);
    cors[co ? 'crossOrigin=anonymous' : 'no crossOrigin'] = await engine.evaluate('__s3.peak(0.99, 400)');
  }
  results.cors = { peaks: cors, console: consoleLines.filter((l) => /CORS|zeroes/i.test(l)) };
  await requestLog(app);

  // 4. Seek accuracy. References (WAV) first so each family has its D baseline.
  const picked = files.filter((f) => !f.endsWith('.wav') && (!values.only || new RegExp(values.only).test(f)));
  const refs = ['clicks.wav', 'long.wav'].filter((w) => picked.some((f) => f.startsWith(w.split('.')[0] ?? '')));
  const order = [...refs, ...picked];
  const dRef: Record<string, number> = {};
  const seeks: Record<string, unknown> = {};
  for (const f of order) {
    const long = f.startsWith('long');
    const family = long ? 'long' : 'clicks';
    const open = async (): Promise<number> =>
      ((await engine.evaluate(`__s3.open(${JSON.stringify(urlOf(f))})`)) as { duration: number }).duration;
    const record = async (t: number | null): Promise<Seg> =>
      (await engine.evaluate(`__s3.segment(${JSON.stringify(t)}, ${String(REC)})`)) as Seg;
    const duration = await open();
    const base = long ? [null, 10.25, 0.5, 30.75, 150.33, 61.5, 175.8, 95.1, 120.6] : [null, 5.75, 0.5, 2.25, 8.6];
    const targets = sweep
      ? [null, ...Array.from({ length: Math.floor(((sweep[1] ?? 0) - (sweep[0] ?? 0)) / (sweep[2] ?? 1)) + 1 }, (_, i) => +((sweep[0] ?? 0) + i * (sweep[2] ?? 1)).toFixed(3))]
      : [...base, Math.max(0, duration - 1.2)];
    // Sequential: one element, seeks forward and backward in this order (how a player is used).
    const seq: Seg[] = [];
    for (const t of targets) seq.push(await record(t));
    const events = await engine.evaluate('__s3.events()');
    const requests = await requestLog(app);
    // Fresh: a new element per target, so seek history cannot matter.
    const fresh: Seg[] = [];
    for (const t of sweep ? [] : targets.slice(1)) {
      await open();
      fresh.push(await record(t));
    }
    await requestLog(app);
    if (f.endsWith('.wav'))
      dRef[family] = median(seq.flatMap((s) => analyze(s, long, sr as number, 0).beeps.map((b) => b.D)));
    const an = (s: Seg): ReturnType<typeof analyze> => analyze(s, long, sr as number, dRef[family] ?? 0);
    const sequential = seq.map(an);
    const freshRows = fresh.map(an);
    seeks[f] = { duration, sequential, fresh: freshRows, events, requests };
    const fmt = (rows: ReturnType<typeof analyze>[]): string => {
      if (!rows.length) return '-';
      const errs = rows.flatMap((r) => r.beeps.map((b) => Math.abs(b.errMs)));
      return `max ${Math.max(...errs).toFixed(1).padStart(7)} | ` + rows.map((r) => `${String(r.target)}:${r.errMs.toFixed(0)}`).join(' ');
    };
    console.log(`${f.padEnd(20)} dur ${duration.toFixed(3).padStart(9)}\n  seq   ${fmt(sequential)}\n  fresh ${fmt(freshRows)}`);
  }
  results.dRef = dRef;
  // Aborted range requests (every seek cancels one) must not leak file descriptors in main.
  await engine.evaluate('__s3.close()');
  const pid = await app.evaluate(() => process.pid);
  await new Promise((r) => setTimeout(r, 1000));
  results.openFixtureFds = readdirSync(`/proc/${String(pid)}/fd`).filter((fd) => {
    try {
      return readlinkSync(`/proc/${String(pid)}/fd/${fd}`).startsWith(dir);
    } catch {
      return false;
    }
  }).length;
  console.log(`fixture files still open in main: ${String(results.openFixtureFds)}`);
  results.seeks = seeks;
  results.console = consoleLines;
} finally {
  await app.close();
}
mkdirSync(join(import.meta.dirname, 'out'), { recursive: true });
const outFile = `out/results${sweep ? '-sweep' : ''}${values.only ? '-' + values.only.replace(/\W+/g, '_') : ''}.json`;
writeFileSync(join(import.meta.dirname, outFile), JSON.stringify(results, null, 1));
console.log(`wrote spikes/s3/${outFile}`);
