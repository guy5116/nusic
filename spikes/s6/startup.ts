// First-render time and memory per configuration.
// Usage: npx tsx spikes/s6/startup.ts "rows=0" "rows=20000" "rows=20000&cols=10" ...
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';

const here = import.meta.dirname;
const pss = (pid: number): number => {
  try {
    return (
      Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0) /
      1024
    );
  } catch {
    return 0;
  }
};
const repeat = Number(process.env.S6_REPEAT ?? 1);
for (const q of process.argv.slice(2)) {
  for (let r = 0; r < repeat; r++) {
    const env = {
      ...process.env,
      S6_USER_DATA: mkdtempSync(join(tmpdir(), 's6-')),
      S6_QUERY: `?${q}`,
    } as Record<string, string>;
    delete env.ELECTRON_RUN_AS_NODE;
    const app = await electron.launch({
      args: [join(here, 'electron-main.mjs')],
      env,
      chromiumSandbox: true,
    });
    const page = await app.firstWindow();
    await page.waitForFunction(() => (window as any).__s6?.marks?.firstPaint, null, {
      timeout: 120_000,
    });
    await page.waitForTimeout(2000);
    const m = await page.evaluate(() => {
      (window as any).gc();
      const s6 = (window as any).__s6;
      return { marks: s6.marks, dom: s6.domStats() };
    });
    if (process.env.S6_SHOT)
      await page.screenshot({
        path: join(here, `out/shot-${q.replace(/[^a-z0-9=]+/gi, '_')}.png`),
      });
    const procs = await app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((p) => ({ pid: p.pid, type: p.type })),
    );
    const byType: Record<string, number> = {};
    for (const p of procs) byType[p.type] = +((byType[p.type] ?? 0) + pss(p.pid)).toFixed(1);
    const total = +Object.values(byType)
      .reduce((a, b) => a + b, 0)
      .toFixed(1);
    const k = m.marks;
    console.log(
      JSON.stringify({
        q,
        renderToCommitMs: Math.round(k.firstCommit - k.renderCall),
        commitToPaintMs: Math.round(k.firstPaint - k.firstCommit),
        renderToPaintMs: Math.round(k.firstPaint - k.renderCall),
        navToPaintMs: Math.round(k.firstPaint),
        dataGenMs: Math.round(k.dataEnd - k.dataStart),
        rowsInDom: m.dom.rowsInDom,
        nodesInDocument: m.dom.nodesInDocument,
        heapMB: m.dom.heapUsedMB,
        pssMB: byType,
        totalPssMB: total,
      }),
    );
    await app.close();
  }
}
