// The browse budgets of testing.md §8 ([local], milestone 1.3), measured the way spike S6 does
// (spikes/s6/README.md, "Method"). Run against the built app (`npx electron-vite build`):
//
//   npx tsx scripts/gen-library.ts --tracks 20000 --out <dir>
//   npx tsx scripts/perf-browse.ts scan   <userData> <dir>   add <dir>, wait for scan and covers
//   npx tsx scripts/perf-browse.ts cold   <userData> [runs]  main start → Songs rows painted
//   npx tsx scripts/perf-browse.ts memory <userData>         PSS while playing, after a forced GC
//   npx tsx scripts/perf-browse.ts scroll <userData>         frame work per scroll mode
//   npx tsx scripts/perf-browse.ts keys   <userData>         keydown → paint per list key
//
// Frame work is main-thread time per frame: from the rAF timestamp to a MessageChannel task
// that runs after the paint. Every userData is a scratch profile; never point it at your own.
import { readFileSync } from 'node:fs';
import type { ElectronApplication, Page } from '@playwright/test';
import { launch, uiWindow } from '../tests/e2e/launch';

const [mode, userData, arg] = process.argv.slice(2);
if (!mode || !userData)
  throw new Error('usage: perf-browse.ts scan|cold|memory|scroll|keys <userData> …');

/** Proportional set size in MB (RSS would count shared pages once per process). */
function pss(pid: number): number {
  try {
    const m = /Pss:\s+(\d+) kB/.exec(readFileSync(`/proc/${String(pid)}/smaps_rollup`, 'utf8'));
    return m ? Number(m[1]) / 1024 : 0;
  } catch {
    return 0;
  }
}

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

async function memory(): Promise<void> {
  const { app, ui } = await open(['--js-flags=--expose-gc']);
  try {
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
    await ui.waitForTimeout(3000);
    await app.evaluate(async ({ webContents }) => {
      (globalThis as unknown as { gc?: () => void }).gc?.();
      await Promise.all(
        webContents
          .getAllWebContents()
          .map((w) => w.executeJavaScript('typeof gc === "function" && gc()')),
      );
    });
    await ui.waitForTimeout(2000);
    const procs = await app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((m) => ({ pid: m.pid, type: m.type })),
    );
    const byProcess = procs.map((p) => ({ type: p.type, mb: Math.round(pss(p.pid)) }));
    console.log(JSON.stringify({ totalMb: byProcess.reduce((s, p) => s + p.mb, 0), byProcess }));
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

if (mode === 'scan') await scan(arg ?? '');
else if (mode === 'cold') await cold(Number(arg ?? 5));
else if (mode === 'memory') await memory();
else if (mode === 'scroll') await scroll();
else if (mode === 'keys') await keys();
else throw new Error(`unknown mode ${mode}`);
