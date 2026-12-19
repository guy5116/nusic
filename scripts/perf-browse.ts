// The browse budgets of testing.md §8 ([local], milestone 1.3), measured the way spike S6 does
// (spikes/s6/README.md, "Method"). Run against the built app (`npx electron-vite build`):
//
//   npx tsx scripts/gen-library.ts --tracks 20000 --out <dir>
//   npx tsx scripts/perf-browse.ts scan   <userData> <dir>   add <dir>, wait for scan and covers
//   npx tsx scripts/perf-browse.ts cold   <userData> [runs]  main start → Songs rows painted
//   npx tsx scripts/perf-browse.ts memory <userData>         PSS per process, settled and steady
//   npx tsx scripts/perf-browse.ts bare   <userData>         the same for a bare Electron window
//   npx tsx scripts/perf-browse.ts scroll <userData>         frame work per scroll mode
//   npx tsx scripts/perf-browse.ts keys   <userData>         keydown → paint per list key
//   npx tsx scripts/perf-browse.ts analysis <userData> [s]   loudness analysis while a song plays: rate, CPU
//   npx tsx scripts/perf-browse.ts stage  <userData> [WxH]   Stage view while playing: frames, CPU
//   npx tsx scripts/perf-browse.ts stage-viz <userData> [WxH] [kind,…]  the same with visualizers
//   npx tsx scripts/perf-browse.ts waveform <userData> [rounds]  the waveform seek bar, off and on in turn
//   npx tsx scripts/perf-browse.ts skins  <userData>         CPU per skin: bar, Stage, paused
//   npx tsx scripts/perf-browse.ts idle   <userData> [rounds]  idle playback: CPU per process, UI busy;
//                                                            then shown and in the tray, untraced
//
// Frame work is main-thread time per frame: from the rAF timestamp to a MessageChannel task
// that runs after the paint. Every userData is a scratch profile; never point it at your own.
// Memory: file-backed PSS is split with every process mapping the same Electron binary, so run
// it with no other Electron app open; `anonMb` does not depend on that.
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { createRequire } from 'node:module';
import { availableParallelism, tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron, type ElectronApplication, type Page } from '@playwright/test';
import { appCommand, fixtureDir, launch, uiWindow } from '../tests/e2e/launch';
import { WAVE_TITLE, waveformSong } from '../tests/fixtures/waveform';

const [mode, userData, arg] = process.argv.slice(2);
if (!mode || !userData)
  throw new Error(
    'usage: perf-browse.ts scan|cold|memory|bare|scroll|keys|analysis|stage|waveform|skins|idle <userData> …',
  );

/**
 * Proportional set size in MB (RSS would count shared pages once per process), split into
 * anonymous (heaps), file-backed (mapped code and data) and shared memory.
 */
function rollup(pid: number): { pss: number; anon: number; file: number; shmem: number } {
  let text = '';
  try {
    text = readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8');
  } catch {
    // the process exited meanwhile
  }
  const mb = (field: string): number =>
    Number(new RegExp(`^${field}:\\s+(\\d+) kB`, 'm').exec(text)?.[1] ?? 0) / 1024;
  return { pss: mb('Pss'), anon: mb('Pss_Anon'), file: mb('Pss_File'), shmem: mb('Pss_Shmem') };
}
const pss = (pid: number): number => rollup(pid).pss;

/**
 * CPU per process since the last call, in % of one core: testing.md §8's unit. Electron's
 * `percentCPUUsage` is a share of all cores (it divides by their count), so it is scaled back
 * (ADR-468): one core flat out reads 100 here.
 */
const cpuOf = (app: ElectronApplication): Promise<Record<string, number>> =>
  app.evaluate(({ app: a, webContents }, cores) => {
    const pages = new Map(
      webContents
        .getAllWebContents()
        .map(
          (w) => [w.getOSProcessId(), new URL(w.getURL()).pathname.split('/')[1] ?? ''] as const,
        ),
    );
    const out: Record<string, number> = {};
    for (const m of a.getAppMetrics()) {
      const kind = m.type === 'Browser' ? 'main' : (pages.get(m.pid) ?? m.name ?? m.type);
      out[kind] = +((out[kind] ?? 0) + m.cpu.percentCPUUsage * cores).toFixed(2);
    }
    return out;
  }, availableParallelism());

async function open(args: string[] = []): Promise<{ app: ElectronApplication; ui: Page }> {
  const app = await launch({ userData: userData ?? '', args });
  const ui = await uiWindow(app);
  await ui.evaluate('globalThis.__name = (f) => f'); // tsx's keepNames helper, for evaluate
  await ui.setViewportSize({ width: 1440, height: 900 });
  return { app, ui };
}
const rowsPainted = (ui: Page) =>
  ui.waitForSelector('[data-ui="track-row"] [role="rowheader"]:not(:empty)', { timeout: 60_000 });

async function scan(dir: string): Promise<void> {
  const { app, ui } = await open();
  try {
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, dir);
    const t = Date.now();
    await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'library.addFolder',
        args: { mode: 'watched' },
        origin: 'menu',
      }),
    );
    for (;;) {
      await new Promise((r) => setTimeout(r, 1000));
      const r = await ui.evaluate(() => window.nusic.library.roots({}));
      const d = await ui.evaluate(() => window.nusic.diagnostics.get({}));
      if (r.ok && d.ok && r.value.roots.every((x) => x.lastScan !== null && x.scan === null)) {
        if (d.value.library.covers.pending > 0) continue;
        console.log(
          `${String(r.value.tracks)} tracks and their covers in ${String(Date.now() - t)} ms`,
        );
        return;
      }
    }
  } finally {
    await app.close();
  }
}

async function cold(runs: number): Promise<void> {
  const all: { ms: number; pssMb: number }[] = [];
  for (let i = 0; i < runs; i++) {
    const app = await launch({ userData: userData ?? '' });
    try {
      const mainStart = await app.evaluate(() => Date.now() - process.uptime() * 1000);
      const ui = await uiWindow(app);
      await ui.evaluate('globalThis.__name = (f) => f');
      const painted = await ui.evaluate(
        () =>
          new Promise<number>((resolve) => {
            const check = (): void => {
              if (document.querySelector('[data-ui="track-row"] [role="rowheader"]')?.textContent) {
                requestAnimationFrame(() => {
                  const ch = new MessageChannel();
                  ch.port1.onmessage = () => {
                    resolve(Date.now());
                  };
                  ch.port2.postMessage(0);
                });
              } else requestAnimationFrame(check);
            };
            check();
          }),
      );
      await ui.waitForTimeout(2000);
      const pids = await app.evaluate(({ app: a }) => a.getAppMetrics().map((m) => m.pid));
      all.push({
        ms: Math.round(painted - mainStart),
        pssMb: Math.round(pids.reduce((s, p) => s + pss(p), 0)),
      });
    } finally {
      await app.close();
    }
  }
  const ms = all.map((r) => r.ms).sort((a, b) => a - b);
  console.log(JSON.stringify({ runs: all, medianMs: ms[Math.floor(ms.length / 2)] }));
}

/** Steady state: V8 hands back startup's young generation only when its memory reducer runs. */
const STEADY_MS = 60_000;

/**
 * Every process after a forced GC everywhere, by kind: main, GPU, utility services by name and
 * windows by page (ui, engine, tasks). `mainHeapMb` shows how much of main's PSS is V8 heap,
 * and how much of that is young generation not yet given back.
 */
async function reading(app: ElectronApplication, at: string): Promise<void> {
  await app.evaluate(async ({ webContents }) => {
    (globalThis as unknown as { gc?: () => void }).gc?.();
    await Promise.all(
      webContents
        .getAllWebContents()
        .map((w) => w.executeJavaScript('typeof gc === "function" && gc()')),
    );
  });
  await new Promise((r) => setTimeout(r, 2000));
  const { procs, heap } = await app.evaluate(({ app: a, webContents }) => {
    const pages = new Map(
      webContents
        .getAllWebContents()
        .map(
          (w) =>
            [
              w.getOSProcessId(),
              new URL(w.getURL() || 'about:blank').pathname.split('/')[1] ?? 'page',
            ] as const,
        ),
    );
    const young = process
      .getBuiltinModule('node:v8')
      .getHeapSpaceStatistics()
      .find((s) => s.space_name === 'new_space');
    const mu = process.memoryUsage();
    return {
      procs: a.getAppMetrics().map((m) => ({
        pid: m.pid,
        kind:
          m.type === 'Browser'
            ? 'main'
            : m.type === 'Tab'
              ? (pages.get(m.pid) ?? 'tab')
              : (m.name ?? m.serviceName ?? m.type),
      })),
      heap: { total: mu.heapTotal, used: mu.heapUsed, young: young?.physical_space_size ?? 0 },
    };
  });
  const rows = procs.map((p) => ({
    kind: p.kind === 'renderer' ? 'ui' : p.kind,
    ...rollup(p.pid),
  }));
  const mb = Math.round;
  console.log(
    JSON.stringify({
      at,
      totalMb: mb(rows.reduce((s, r) => s + r.pss, 0)),
      anonMb: mb(rows.reduce((s, r) => s + r.anon, 0)),
      mainHeapMb: {
        total: mb(heap.total / 2 ** 20),
        used: mb(heap.used / 2 ** 20),
        young: mb(heap.young / 2 ** 20),
      },
      byProcess: rows.map((r) => ({
        kind: r.kind,
        pss: mb(r.pss),
        anon: mb(r.anon),
        file: mb(r.file),
        shmem: mb(r.shmem),
      })),
    }),
  );
}

/** A settled reading (~10 s after launch) and a steady one (STEADY_MS after launch). */
async function readings(app: ElectronApplication, launched: number): Promise<void> {
  await new Promise((r) => setTimeout(r, 3000));
  await reading(app, 'settled');
  await new Promise((r) => setTimeout(r, Math.max(0, launched + STEADY_MS - Date.now())));
  await reading(app, 'steady');
}

async function memory(): Promise<void> {
  const launched = Date.now();
  const { app, ui } = await open(['--js-flags=--expose-gc']);
  try {
    const roots = await ui.evaluate(() => window.nusic.library.roots({}));
    if (roots.ok && roots.value.tracks > 0) {
      await rowsPainted(ui);
      // Element playback from the Songs view, then a scroll through it.
      await ui.locator('[data-ui="track-row"]').first().dblclick();
      await ui.waitForSelector('[data-ui="now-playing"][data-state="playing"]');
      await ui.evaluate(async () => {
        const main = document.querySelector<HTMLElement>('[data-ui="content"]');
        for (let i = 0; i < 200 && main; i++) {
          main.scrollTop += 2000;
          await new Promise((r) => requestAnimationFrame(r));
        }
      });
    }
    await readings(app, launched);
  } finally {
    await app.close();
  }
}

/** The floor every Electron app pays: one sandboxed window on about:blank, measured alike. */
async function bare(): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-bare-'));
  const main = join(dir, 'main.mjs');
  writeFileSync(
    main,
    `import { app, BrowserWindow } from 'electron';
app.enableSandbox();
app.setPath('userData', ${JSON.stringify(userData)});
app.whenReady().then(() =>
  new BrowserWindow({ width: 1440, height: 900, webPreferences: { sandbox: true, contextIsolation: true } })
    .loadURL('about:blank'));
`,
  );
  const launched = Date.now();
  const app = await electron.launch({
    executablePath: createRequire(import.meta.url)('electron') as string,
    args: [main, '--js-flags=--expose-gc'],
    chromiumSandbox: true,
  });
  try {
    await (await app.firstWindow()).waitForLoadState();
    await readings(app, launched);
  } finally {
    await app.close();
  }
}

async function scroll(): Promise<void> {
  const { app, ui } = await open();
  try {
    await rowsPainted(ui);
    const rows = await ui.getAttribute('[data-ui="track-table"]', 'aria-rowcount');
    await ui.waitForTimeout(1000);
    const scripted = await ui.evaluate(async () => {
      const main = document.querySelector<HTMLElement>('[data-ui="content"]');
      if (!main) throw new Error('no content sheet');
      const stats = (works: number[]) => {
        const s = [...works].sort((a, b) => a - b);
        const p = (q: number) =>
          +(s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0).toFixed(1);
        return {
          frames: s.length,
          p50: p(0.5),
          p99: p(0.99),
          max: +(s[s.length - 1] ?? 0).toFixed(1),
          over6_9: s.filter((x) => x > 6.94).length,
          over16_7: s.filter((x) => x > 16.7).length,
        };
      };
      // One scroll step per frame, set in the post-paint task, so its work lands in the next frame.
      const drive = (step: (i: number, ts: number) => number | null) =>
        new Promise<ReturnType<typeof stats>>((resolve) => {
          const works: number[] = [];
          let i = 0;
          const frame = (ts: number): void => {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => {
              if (i > 0) works.push(performance.now() - ts);
              const top = step(i++, ts);
              if (top === null) {
                resolve(stats(works));
                return;
              }
              main.scrollTop = top;
              requestAnimationFrame(frame);
            };
            ch.port2.postMessage(0);
          };
          requestAnimationFrame(frame);
        });
      const out: Record<string, unknown> = {};
      main.scrollTop = 0;
      out.slow16px = await drive((i) => (i < 1500 ? i * 16 : null));
      main.scrollTop = 0;
      out.sweep800px = await drive((i) => (i < 1000 ? i * 800 : null));
      for (const v0 of [30_000, 60_000, 120_000]) {
        main.scrollTop = 0;
        let t0 = -1;
        const tau = 325; // ms, the decay of a touchpad fling
        out[`fling${String(v0 / 1000)}k`] = await drive((_i, ts) => {
          if (t0 < 0) t0 = ts;
          const t = ts - t0;
          return t > 6 * tau ? null : ((v0 * tau) / 1000) * (1 - Math.exp(-t / tau));
        });
      }
      let seed = 7;
      const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
      // Scrollbar drags: every row is new each frame.
      out.jumps300 = await drive((i) => (i < 300 ? rand() * main.scrollHeight : null));
      main.scrollTop = 0;
      // A passive recorder for the wheel, read from outside.
      const works: number[] = [];
      const frame = (ts: number): void => {
        const ch = new MessageChannel();
        ch.port1.onmessage = () => {
          works.push(performance.now() - ts);
          requestAnimationFrame(frame);
        };
        ch.port2.postMessage(0);
      };
      (globalThis as unknown as { take: () => unknown }).take = () => {
        const r = stats(works.slice(1));
        works.length = 0;
        return r;
      };
      requestAnimationFrame(frame);
      return out;
    });
    const take = () => ui.evaluate(() => (globalThis as unknown as { take: () => unknown }).take());
    const box = await ui.locator('[data-ui="content"]').boundingBox();
    if (!box) throw new Error('no content sheet');
    await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await take();
    for (let i = 0; i < 300; i++) {
      await ui.mouse.wheel(0, 120);
      await ui.waitForTimeout(8);
    }
    const wheel300x120 = await take();
    console.log(JSON.stringify({ rows, ...scripted, wheel300x120 }, null, 1));
  } finally {
    await app.close();
  }
}

/** Keyboard: keydown → the task after the next paint, 20 presses per key. */
async function keys(): Promise<void> {
  const { app, ui } = await open();
  try {
    await rowsPainted(ui);
    await ui.waitForTimeout(1000);
    await ui.evaluate(() => {
      const lat: number[] = [];
      (globalThis as unknown as { lat: number[] }).lat = lat;
      addEventListener(
        'keydown',
        (e) => {
          const t0 = e.timeStamp;
          requestAnimationFrame(() => {
            const ch = new MessageChannel();
            ch.port1.onmessage = () => lat.push(performance.now() - t0);
            ch.port2.postMessage(0);
          });
        },
        { capture: true },
      );
    });
    await ui.locator('[data-ui="track-row"][data-index="0"]').click();
    const out: Record<string, { p50: number; max: number }> = {};
    for (const key of [
      'ArrowDown',
      'PageDown',
      'End',
      'Home',
      'Shift+ArrowDown',
      'Control+a',
      'Escape',
    ]) {
      await ui.evaluate(() => {
        (globalThis as unknown as { lat: number[] }).lat.length = 0;
      });
      for (let i = 0; i < 20; i++) {
        await ui.keyboard.press(key);
        await ui.waitForTimeout(30);
      }
      await ui.waitForTimeout(200);
      const lat = (
        await ui.evaluate(() => [...(globalThis as unknown as { lat: number[] }).lat])
      ).sort((a, b) => a - b);
      out[key] = {
        p50: +(lat[Math.floor(lat.length / 2)] ?? 0).toFixed(1),
        max: +(lat.at(-1) ?? 0).toFixed(1),
      };
    }
    console.log(JSON.stringify(out));
  } finally {
    await app.close();
  }
}

/**
 * Loudness analysis of a scanned library (phase-4 §4.2, [local]): throughput, and the CPU each
 * app process uses while a track plays on repeat, during the analysis and after it.
 */
async function analysis(limitS: number): Promise<void> {
  const { app, ui } = await open();
  try {
    // A song of real length on repeat (ADR-469; ADR-468 played a fixture clip of a few seconds).
    const send = sender(ui);
    const song = await addTones(app, ui);
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: song });
    const cpu = (): Promise<Record<string, number>> => cpuOf(app);
    const status = async () => {
      const d = await ui.evaluate(() => window.nusic.diagnostics.get({}));
      if (!d.ok) throw new Error(d.error.code);
      return d.value.analysis;
    };
    const mean = (samples: Record<string, number>[]): Record<string, number> => {
      const out: Record<string, number> = {};
      for (const s of samples)
        for (const [k, v] of Object.entries(s)) out[k] = (out[k] ?? 0) + v / samples.length;
      return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, +v.toFixed(2)]));
    };
    await cpu();
    const start = await status();
    const t = Date.now();
    const during: Record<string, number>[] = [];
    // `limitS` stops early: a sample of the rate and CPU, not the whole fixture.
    for (let s = start; s.pending > 0 && Date.now() - t < limitS * 1000; s = await status()) {
      await new Promise((r) => setTimeout(r, 5000));
      during.push(await cpu());
    }
    const ms = Date.now() - t;
    const end = await status();
    // Idle playback once the queue is empty; skipped when stopped early.
    const after: Record<string, number>[] = [];
    for (let i = 0; i < 6 && end.pending === 0; i++) {
      await new Promise((r) => setTimeout(r, 5000));
      after.push(await cpu());
    }
    console.log(
      JSON.stringify({
        tracks: end.done + end.failed - start.done - start.failed,
        failed: end.failed,
        pending: end.pending,
        workers: end.workers,
        ms,
        perSecond: +((1000 * (end.done - start.done)) / ms).toFixed(1),
        cpuDuring: mean(during),
        cpuAfter: mean(after),
      }),
    );
  } finally {
    await app.close();
  }
}

/** Dispatches a command from the UI window. */
const sender =
  (ui: Page) =>
  (id: string, args: object = {}): Promise<unknown> =>
    ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);

/**
 * Adds a folder holding the generated 180 s seek fixture (changing tones) as "Tones" and returns
 * its track ID once indexed: a song of real length, so playing it on repeat is idle playback, not
 * a track restarting every few seconds.
 */
async function addTones(app: ElectronApplication, ui: Page): Promise<number> {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-perf-tones-')), 'Music');
  mkdirSync(music, { recursive: true });
  copyFileSync(join(fixtureDir, 'seek.flac'), join(music, 'Tones.flac'));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await sender(ui)('library.addFolder', { mode: 'watched' });
  for (;;) {
    await new Promise((r) => setTimeout(r, 500));
    const r = await ui.evaluate(() => window.nusic.library.search({ query: 'Tones' }));
    const id = r.ok ? r.value.tracks[0] : undefined;
    if (id !== undefined) return id;
  }
}

/**
 * 10 s of frames in the UI window: intervals (the display rate shows as their median; a dropped
 * frame is an interval over 1.5 times it), main-thread work per frame, and CPU per process. `busy`
 * is the renderer main thread's whole task time over those 10 s, in ms per second, from
 * Chromium's own counters (CDP Performance.getMetrics): it counts the work between frames too.
 */
function meter(app: ElectronApplication, ui: Page) {
  const tasks = async () => {
    const cdp = await ui.context().newCDPSession(ui);
    await cdp.send('Performance.enable');
    return async (): Promise<Record<string, number>> => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const m = new Map(metrics.map((x) => [x.name, x.value]));
      return Object.fromEntries(
        ['TaskDuration', 'ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'].map((k) => [
          k,
          m.get(k) ?? 0,
        ]),
      );
    };
  };
  const counters = tasks();
  const cpu = (): Promise<Record<string, number>> => cpuOf(app);
  return async () => {
    const read = await counters;
    const before = await read();
    await cpu(); // starts the CPU window
    const frames = await ui.evaluate(
      () =>
        new Promise<{ interval: number[]; work: number[] }>((resolve) => {
          const interval: number[] = [];
          const work: number[] = [];
          let last = 0;
          const end = performance.now() + 10_000;
          const frame = (ts: number): void => {
            if (last) interval.push(ts - last);
            last = ts;
            const ch = new MessageChannel();
            ch.port1.onmessage = () => {
              work.push(performance.now() - ts);
              if (performance.now() < end) requestAnimationFrame(frame);
              else resolve({ interval, work });
            };
            ch.port2.postMessage(0);
          };
          requestAnimationFrame(frame);
        }),
    );
    const stats = (xs: number[]) => {
      const s = [...xs].sort((a, b) => a - b);
      const p = (q: number) =>
        +(s[Math.min(s.length - 1, Math.floor(q * s.length))] ?? 0).toFixed(2);
      return { n: s.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) };
    };
    const interval = stats(frames.interval);
    return {
      fps: +(1000 / interval.p50).toFixed(1),
      dropped: frames.interval.filter((x) => x > interval.p50 * 1.5).length,
      interval,
      work: stats(frames.work),
      cpu: await cpu(),
      busy: Object.fromEntries(
        Object.entries(await read()).map(([k, v]) => [
          k,
          +(((v - (before[k] ?? 0)) * 1000) / 10).toFixed(1),
        ]),
      ),
    };
  };
}

/**
 * Stage view (phase-7 §7.1, ADR-445) at a window size, while playing: frame intervals (the display
 * rate shows as their median; a dropped frame is an interval over 1.5 times it), main-thread work
 * per frame, and CPU per process, each against the same 10 s with Stage closed. Two runs: one
 * song on repeat with synced lyrics changing line every 0.3 s and word every 20 ms, and the library
 * in order, so the cover changes every 2 s.
 */
async function stage(size: string): Promise<void> {
  const [width = 1440, height = 900] = size.split('x').map(Number);
  const { app, ui } = await open();
  try {
    await ui.setViewportSize({ width, height });
    const all = await ui.evaluate(() =>
      window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
    );
    if (!all.ok) throw new Error(all.error.code);
    const send = sender(ui);
    const measure = meter(app, ui);
    const first = all.value.ids[0] ?? 0;
    const words = 'Amazing grace how sweet the sound that saved a wretch like me'.split(' ');
    const lines = Array.from({ length: 6 }, (_, i) => ({
      ms: 100 + i * 300,
      text: words.join(' '),
      words: words.map((w, j) => ({ ms: 100 + i * 300 + j * 20, text: `${w} ` })),
    }));
    await send('lyrics.save', { trackId: first, lyrics: { synced: true, lines } });
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: first });
    await ui.waitForTimeout(2000);
    const lyricsClosed = await measure();
    await send('view.toggleStage');
    await ui.locator('[data-ui="stage-lyrics"]').waitFor();
    await ui.waitForTimeout(1000);
    const lyricsOpen = await measure();
    await send('view.closeStage');
    await send('player.repeat', { mode: 'off' });
    await send('queue.playContext', {
      source: { kind: 'view', name: 'songs' },
      trackIds: all.value.ids,
      index: 0,
    });
    await ui.waitForTimeout(2000);
    const coversClosed = await measure();
    await send('view.toggleStage');
    await ui.waitForTimeout(1000);
    const coversOpen = await measure();
    console.log(
      JSON.stringify(
        {
          size: `${String(width)}x${String(height)}`,
          lyricsClosed,
          lyricsOpen,
          coversClosed,
          coversOpen,
        },
        null,
        1,
      ),
    );
  } finally {
    await app.close();
  }
}

/**
 * Stage view with each visualizer (phase-7 §7.2, `[local]`): a 180 s song of changing tones (the
 * seek fixture) with synced lyrics at a singer's pace (a line every 3 s, a word every 300 ms),
 * Stage open, measured as `stage` does, first without a visualizer, then with each in `kinds`.
 */
async function stageViz(size: string, kinds: string[]): Promise<void> {
  const [width = 2560, height = 1440] = size.split('x').map(Number);
  const { app, ui } = await open();
  try {
    await ui.setViewportSize({ width, height });
    const send = sender(ui);
    const id = await addTones(app, ui);
    const words = 'Amazing grace how sweet the sound that saved a wretch like me'.split(' ');
    const lines = Array.from({ length: 60 }, (_, i) => ({
      ms: i * 3000,
      text: words.slice(0, 9).join(' '),
      words: words.slice(0, 9).map((w, j) => ({ ms: i * 3000 + j * 300, text: `${w} ` })),
    }));
    await send('lyrics.save', { trackId: id, lyrics: { synced: true, lines } });
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: id });
    await send('view.toggleStage');
    await ui.locator('[data-ui="stage-lyrics"]').waitFor();
    const measure = meter(app, ui);
    const out: Record<string, unknown> = { size: `${String(width)}x${String(height)}` };
    for (const kind of ['none', ...kinds]) {
      await ui.evaluate(
        (k) => window.nusic.settings.set({ id: 'visualizer.stage', value: k }),
        kind,
      );
      await ui.waitForTimeout(1500);
      const backend = await ui
        .locator('[data-ui="visualizer"]')
        .getAttribute('data-state', { timeout: 1000 })
        .catch(() => null);
      const drawn = () => ui.evaluate(() => window.nusicVizDebug.frames('stage'));
      // Milkdrop draws in its own frame (ADR-477): count those too.
      const inFrame = (): Promise<number> =>
        ui
          .frames()
          .find((f) => f.url().startsWith('nusic-viz:'))
          ?.evaluate(() => window.nusicVizFrameDebug.frames()) ?? Promise.resolve(0);
      const before = await drawn();
      const framesBefore = await inFrame();
      const m = await measure();
      // The visualizer's own frames a second over the 10 s.
      out[kind] = {
        backend,
        vizFps: ((await drawn()) - before) / 10,
        frameFps: ((await inFrame()) - framesBefore) / 10,
        ...m,
      };
    }
    await ui.evaluate(() => window.nusic.settings.set({ id: 'visualizer.stage', value: 'none' }));
    console.log(JSON.stringify(out, null, 1));
  } finally {
    await app.close();
  }
}

/**
 * Now-playing skins (phase-7 §7.4, ADR-491): CPU per process over 10 s for each skin, with the
 * song playing in the bar, playing in Stage view, and paused in the bar. Nothing asks for frames
 * meanwhile (no rAF), so what draws is the page's own animation.
 */
async function skins(): Promise<void> {
  const { app, ui } = await open();
  try {
    const all = await ui.evaluate(() =>
      window.nusic.library.list({ source: { kind: 'all', sort: { by: 'album', desc: false } } }),
    );
    if (!all.ok) throw new Error(all.error.code);
    const rows = await ui.evaluate(
      (ids) => window.nusic.library.rows({ ids }),
      all.value.ids.slice(0, 200),
    );
    const first = (rows.ok ? rows.value.rows.find((r) => r.art !== null)?.id : undefined) ?? 1;
    const send = sender(ui);
    const cpu = (): Promise<Record<string, number>> => cpuOf(app);
    const measure = async (): Promise<Record<string, number>> => {
      await cpu();
      await ui.waitForTimeout(10_000);
      return cpu();
    };
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: first });
    const out: Record<string, unknown> = {};
    for (const skin of ['cover', 'vinyl', 'cassette', 'cd', 'minimal']) {
      await send('view.setSkin', { skin });
      await send('playback.play');
      await ui.waitForTimeout(1000);
      const bar = await measure();
      await send('view.toggleStage');
      await ui.waitForTimeout(1000);
      const stage = await measure();
      await send('view.closeStage');
      await send('playback.pause');
      await ui.waitForTimeout(1000);
      out[skin] = { bar, stage, paused: await measure() };
    }
    console.log(JSON.stringify(out, null, 1));
  } finally {
    await app.close();
  }
}

/**
 * The waveform seek bar (phase-7 §7.3, ADR-486) while a song plays, in the bar and in Stage view,
 * 10 s with `layout.waveform` off, then on, `rounds` times: frames, main-thread work and CPU, and
 * the median of each. Adds a generated 90 s song with chapters (tests/fixtures/waveform.ts) and
 * waits for its analysis.
 */
async function waveform(rounds: number): Promise<void> {
  const { app, ui } = await open();
  try {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-perf-wave-'));
    waveformSong(dir);
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, dir);
    const send = sender(ui);
    const measure = meter(app, ui);
    await send('library.addFolder', { mode: 'watched' });
    let id: number | undefined;
    for (let i = 0; i < 120 && id === undefined; i++) {
      await ui.waitForTimeout(500);
      const r = await ui.evaluate((q) => window.nusic.library.search({ query: q }), WAVE_TITLE);
      id = r.ok ? r.value.tracks[0] : undefined;
    }
    if (id === undefined) throw new Error(`${WAVE_TITLE} was not indexed`);
    const set = (on: boolean) =>
      ui.evaluate((v) => window.nusic.settings.set({ id: 'layout.waveform', value: v }), on);
    await set(true);
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: id });
    const drawn = ui.locator('[data-ui="now-playing-waveform"]').first();
    await drawn.waitFor({ timeout: 120_000 });
    await ui.waitForTimeout(1000);
    type Reading = Awaited<ReturnType<typeof measure>>;
    const out: Record<string, Reading[]> = {};
    for (const where of ['bar', 'stage'] as const) {
      if (where === 'stage') await send('view.toggleStage');
      // Off and on in turn, so a load that comes and goes falls on both.
      for (let round = 0; round < rounds; round++) {
        await set(false);
        await ui.waitForTimeout(1000);
        (out[`${where}Off`] ??= []).push(await measure());
        await set(true);
        await drawn.waitFor();
        await ui.waitForTimeout(1000);
        (out[`${where}On`] ??= []).push(await measure());
      }
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const summary = Object.fromEntries(
      Object.entries(out).map(([k, rs]) => [
        k,
        {
          workP50: median(rs.map((r) => r.work.p50)),
          workP95: median(rs.map((r) => r.work.p95)),
          workP99: median(rs.map((r) => r.work.p99)),
          busy: median(rs.map((r) => r.busy.TaskDuration ?? 0)),
          style: median(rs.map((r) => r.busy.RecalcStyleDuration ?? 0)),
          layout: median(rs.map((r) => r.busy.LayoutDuration ?? 0)),
          dropped: median(rs.map((r) => r.dropped)),
          frames: median(rs.map((r) => r.interval.n)),
          uiCpu: median(rs.map((r) => r.cpu.renderer ?? 0)), // the UI window: out/renderer
        },
      ]),
    );
    console.log(JSON.stringify({ rounds, summary, out }, null, 1));
  } finally {
    await app.close();
  }
}

/**
 * Idle playback (testing.md §8: < 2% of one core, no visualizer): a 180 s song (the seek fixture)
 * on repeat in the bar with the default settings, once analysis has nothing left, and nothing
 * asking for frames. CPU per process and the UI renderer's main-thread time (CDP's counters, ms a
 * second) over `rounds` windows of 10 s each, then the same paused; the median of each. Then, on
 * Linux, shown and in the tray with no DevTools attached (`untraced`).
 */
async function idle(rounds: number): Promise<void> {
  const { app, ui } = await open();
  try {
    const send = sender(ui);
    const id = await addTones(app, ui);
    for (;;) {
      const d = await ui.evaluate(() => window.nusic.diagnostics.get({}));
      if (d.ok && d.value.analysis.pending === 0 && d.value.analysis.running === 0) break;
      await new Promise((r) => setTimeout(r, 2000));
    }
    await send('player.repeat', { mode: 'one' });
    await send('playback.playTrack', { trackId: id });
    await ui.waitForTimeout(3000);
    const cdp = await ui.context().newCDPSession(ui);
    await cdp.send('Performance.enable');
    const counters = async (): Promise<Record<string, number>> => {
      const { metrics } = await cdp.send('Performance.getMetrics');
      const m = new Map(metrics.map((x) => [x.name, x.value]));
      return Object.fromEntries(
        ['TaskDuration', 'ScriptDuration', 'RecalcStyleDuration', 'LayoutDuration'].map((k) => [
          k,
          m.get(k) ?? 0,
        ]),
      );
    };
    const window10s = async () => {
      const before = await counters();
      await cpuOf(app);
      await new Promise((r) => setTimeout(r, 10_000));
      const cpu = await cpuOf(app);
      const after = await counters();
      const busy = Object.fromEntries(
        Object.entries(after).map(([k, v]) => [
          k,
          +(((v - (before[k] ?? 0)) * 1000) / 10).toFixed(1),
        ]),
      );
      return { cpu, busy };
    };
    type Reading = Awaited<ReturnType<typeof window10s>>;
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const summary = (rs: Reading[]) => {
      const keys = new Set(rs.flatMap((r) => [...Object.keys(r.cpu), ...Object.keys(r.busy)]));
      return Object.fromEntries(
        [...keys].map((k) => [
          k,
          median(rs.map((r) => (k in r.busy ? (r.busy[k] ?? 0) : (r.cpu[k] ?? 0)))),
        ]),
      );
    };
    const out: Record<string, unknown> = {};
    const phases: [string, () => Promise<unknown>][] = [
      ['playing', () => Promise.resolve()],
      ['paused', () => send('playback.pause')],
    ];
    for (const [name, setup] of phases) {
      await setup();
      await ui.waitForTimeout(2000);
      const rs: Reading[] = [];
      for (let i = 0; i < rounds; i++) rs.push(await window10s());
      out[name] = { median: summary(rs), rounds: rs };
    }
    console.log(JSON.stringify(out, null, 1));
  } finally {
    await app.close();
  }
  if (process.platform !== 'linux') return;
  // Shown and in the tray, with no DevTools attached (ADR-538).
  for (const [name, tray] of [
    ['shown, no DevTools', false],
    ['tray, no DevTools', true],
  ] as const) {
    // A fresh profile has no settings file until a setting changes.
    const file = join(userData ?? '', 'settings.json');
    const settings = (
      existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : { schemaVersion: 1, values: {} }
    ) as { values: Record<string, unknown> };
    settings.values['window.startMinimized'] = tray;
    writeFileSync(file, JSON.stringify(settings));
    console.log(JSON.stringify({ [name]: await untraced(rounds) }, null, 1));
  }
}

/**
 * Idle playback with no DevTools attached: Playwright's focus emulation keeps a hidden page
 * visible and compositing at the display's rate, so a window in the tray can't be measured
 * through it (ADR-538). Starts the dev build with `--play Tones`, lets start-up settle for 35 s,
 * then reads each process's CPU from /proc (Linux) for `rounds` × 10 s: medians, % of one core.
 */
async function untraced(rounds: number): Promise<Record<string, number>> {
  const cmd = appCommand(['--play', 'Tones']);
  const child = spawn(cmd.exe, cmd.args, {
    env: { ...process.env, NUSIC_USER_DATA: userData ?? '' },
    stdio: 'ignore',
    detached: true,
  });
  const root = child.pid;
  if (root === undefined) throw new Error(`could not start ${cmd.exe}`);
  const ticks = (pid: number): number => {
    try {
      const f =
        readFileSync(`/proc/${String(pid)}/stat`, 'utf8')
          .split(') ')[1]
          ?.split(' ') ?? [];
      return Number(f[11]) + Number(f[12]);
    } catch {
      return NaN; // exited meanwhile
    }
  };
  const kindOf = (pid: number): string => {
    try {
      const argv = readFileSync(`/proc/${String(pid)}/cmdline`, 'utf8').split(/[\0 ]/);
      const flag = (name: string): string =>
        argv.find((a) => a.startsWith(`--${name}=`))?.split('=')[1] ?? '';
      // A tool the app started (ffmpeg, ffprobe) goes by its own name.
      if (pid !== root && !flag('type'))
        return readFileSync(`/proc/${String(pid)}/comm`, 'utf8').trim();
      const type = flag('type') || 'main';
      if (type === 'utility') return flag('utility-sub-type').split('.').pop() ?? type;
      if (type !== 'renderer') return type;
      // Every renderer but the engine's: the UI, and the tasks or mini window if one is open.
      const threads = readdirSync(`/proc/${String(pid)}/task`).map((t) =>
        readFileSync(`/proc/${String(pid)}/task/${t}/comm`, 'utf8'),
      );
      return threads.some((t) => t.startsWith('Realtime AudioW')) ? 'engine' : 'renderer';
    } catch {
      return 'gone';
    }
  };
  const tree = (): number[] => {
    const kids = new Map<number, number[]>();
    for (const d of readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      let stat: string;
      try {
        stat = readFileSync(`/proc/${d}/stat`, 'utf8');
      } catch {
        continue; // it exited meanwhile
      }
      const ppid = Number(/\) \S+ (\d+)/.exec(stat)?.[1]);
      kids.set(ppid, [...(kids.get(ppid) ?? []), Number(d)]);
    }
    const out: number[] = [];
    for (let todo = [root]; todo.length;) {
      const pid = todo.pop() ?? -1;
      out.push(pid);
      todo = [...todo, ...(kids.get(pid) ?? [])];
    }
    return out;
  };
  const tick = 100; // USER_HZ on every Linux build Electron supports
  try {
    await new Promise((r) => setTimeout(r, 35_000));
    const rs: Record<string, number>[] = [];
    for (let i = 0; i < rounds; i++) {
      const pids = tree();
      const before = new Map(pids.map((p) => [p, ticks(p)]));
      await new Promise((r) => setTimeout(r, 10_000));
      const r: Record<string, number> = {};
      for (const p of pids) {
        const used = ticks(p) - (before.get(p) ?? NaN);
        if (!Number.isFinite(used)) continue;
        const k = kindOf(p);
        r[k] = +((r[k] ?? 0) + (used / tick / 10) * 100).toFixed(2);
      }
      rs.push(r);
    }
    const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)] ?? 0;
    const keys = new Set(rs.flatMap((r) => Object.keys(r)));
    return Object.fromEntries([...keys].map((k) => [k, median(rs.map((r) => r[k] ?? 0))]));
  } finally {
    process.kill(-root, 'SIGTERM');
    await new Promise((r) => setTimeout(r, 3000));
  }
}

if (mode === 'scan') await scan(arg ?? '');
else if (mode === 'idle') await idle(Number(arg ?? 5));
else if (mode === 'skins') await skins();
else if (mode === 'waveform') await waveform(Number(arg ?? 5));
else if (mode === 'stage') await stage(arg ?? '1440x900');
else if (mode === 'stage-viz')
  await stageViz(arg ?? '2560x1440', (process.argv[5] ?? 'bars,spectrogram,particles').split(','));
else if (mode === 'analysis') await analysis(Number(arg ?? Infinity));
else if (mode === 'cold') await cold(Number(arg ?? 5));
else if (mode === 'memory') await memory();
else if (mode === 'bare') await bare();
else if (mode === 'scroll') await scroll();
else if (mode === 'keys') await keys();
else throw new Error(`unknown mode ${mode}`);
