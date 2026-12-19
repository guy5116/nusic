// S3-4 (ADR-570): a portable library keeps its covers in its own `.nusic/covers` (ADR-342), and
// what reads a stored cover (here the album-art palette) reads them there, not the profile's.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { PORTABLE_LIBRARY_DIR } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');

test('a portable library’s album art reaches the album-art palette', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'nusic-e2e-portable-'));
  const gen = spawnSync(
    process.execPath,
    [
      join(repo, 'node_modules/tsx/dist/cli.mjs'),
      'scripts/gen-library.ts',
      '--tracks',
      '12',
      '--out',
      folder,
    ],
    { cwd: repo, encoding: 'utf8' },
  );
  expect(gen.status, gen.stderr).toBe(0);
  mkdirSync(join(folder, PORTABLE_LIBRARY_DIR)); // after: gen-library empties its folder
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-portable-profile-'));
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({
      schemaVersion: 1,
      values: { 'onboarding.step': 'done', 'library.portablePath': folder },
    }),
  );
  const app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    let art = '';
    await expect
      .poll(
        async () => {
          const r = await ui.evaluate(() => window.nusic.library.albums({}));
          art = r.ok ? (r.value.albums.find((a) => a.art !== null)?.art ?? '') : '';
          return art;
        },
        { timeout: 30_000 },
      )
      .not.toBe('');
    expect(existsSync(join(folder, PORTABLE_LIBRARY_DIR, 'covers', art))).toBe(true);
    expect(existsSync(join(userData, 'covers', art))).toBe(false);
    // The palette comes from the thumbnail, made once the cover is stored.
    await expect
      .poll(
        async () => {
          const p = await ui.evaluate((hash) => window.nusic.covers.palette({ hash }), art);
          return p.ok ? (p.value.swatches?.length ?? 0) : 0;
        },
        { timeout: 30_000 },
      )
      .toBeGreaterThan(0);
  } finally {
    await app.close();
  }
});
