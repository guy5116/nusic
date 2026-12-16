// npm run shot -- <view> [--theme <name>] [--size 1440x900]
// Launches the app, opens a view and writes PNGs to .artifacts/shots/ (testing.md §7).
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { launch, uiWindow } from '../tests/e2e/launch';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    theme: { type: 'string' },
    size: { type: 'string', default: '1440x900' },
    'user-data': { type: 'string' },
  },
});
const view = positionals[0] ?? 'shell';
const [width, height] = values.size.split('x').map(Number);
if (!width || !height) throw new Error('--size must look like 1440x900');

const outDir = join(import.meta.dirname, '../.artifacts/shots');
mkdirSync(outDir, { recursive: true });

const app = await launch({
  ...(values['user-data'] ? { userData: values['user-data'] } : {}),
  env: { NUSIC_SHOT: '1', ...(values.theme ? { NUSIC_THEME: values.theme } : {}) },
});
try {
  const page = await uiWindow(app);
  await page.setViewportSize({ width, height });
  await page.evaluate((v) => {
    window.location.hash = v === 'shell' ? '#/' : `#/${v}`;
  }, view);
  await page.waitForTimeout(800);
  const file = join(
    outDir,
    `${view}${values.theme ? `-${values.theme}` : ''}-${String(width)}x${String(height)}.png`,
  );
  await page.screenshot({ path: file });
  console.log(file);
} finally {
  await app.close();
}
