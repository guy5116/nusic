// CPU-profiles the initial load (or a sort) through CDP and prints the hottest functions.
// Usage: npx tsx spikes/s6/profile.ts [load|sort] [?rows=50000]
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';

const here = import.meta.dirname;
const what = process.argv[2] ?? 'load';
const env = {
  ...process.env,
  S6_USER_DATA: mkdtempSync(join(tmpdir(), 's6-')),
  S6_QUERY: process.argv[3] ?? '',
} as Record<string, string>;
delete env.ELECTRON_RUN_AS_NODE;
const app = await electron.launch({
  args: [join(here, 'electron-main.mjs')],
  env,
  chromiumSandbox: true,
});
const page = await app.firstWindow();
const ready = () =>
  page.waitForFunction(() => (window as any).__s6?.marks?.firstPaint, null, { timeout: 60_000 });
await ready();
const cdp = await page.context().newCDPSession(page);
await cdp.send('Profiler.enable');
await cdp.send('Profiler.setSamplingInterval', { interval: 200 });
await cdp.send('Profiler.start');
if (what === 'load') {
  await page.reload();
  await ready();
} else {
  await page.getByRole('columnheader', { name: 'Artist' }).click();
  await page.waitForFunction(
    () => (window as any).__s6.marks.lastPaint > (window as any).__s6.input.pointerup,
  );
}
const { profile } = (await cdp.send('Profiler.stop')) as any;
writeFileSync(join(here, `out/${what}.cpuprofile`), JSON.stringify(profile));
const dt = new Map<number, number>();
for (let i = 0; i < profile.samples.length; i++)
  dt.set(profile.samples[i], (dt.get(profile.samples[i]) ?? 0) + profile.timeDeltas[i] / 1000);
const self = new Map<string, number>();
for (const n of profile.nodes) {
  const f = n.callFrame;
  const key = `${f.functionName || '(anon)'} ${f.url.split('/').pop()}:${f.lineNumber}`;
  self.set(key, (self.get(key) ?? 0) + (dt.get(n.id) ?? 0));
}
console.log(await page.evaluate(() => (window as any).__s6.marks));
console.log(
  [...self]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 30)
    .map(([k, v]) => `${v.toFixed(1).padStart(8)} ms  ${k}`)
    .join('\n'),
);
await app.close();
