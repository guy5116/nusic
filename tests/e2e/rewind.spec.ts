// Milestone 7.6 (phase-7 §7.6): Rewind, a year as story cards counted on this computer, local
// plays and imported history alike; saved as PNGs the tasks window draws, into a folder the user
// picks, never over a file that is there.
import { mkdtempSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { writePlays, type PlayRow } from '../fixtures/plays';
import { launch, uiWindow } from './launch';

test('Rewind shows the year as story cards and saves them as PNGs', async () => {
  const app = await launch();
  const ui = await uiWindow(app);
  const year = new Date().getFullYear() - 1;
  const play = (artists: string, month: number, hour: number, source = 'local'): PlayRow => ({
    trackId: null,
    snapshot: JSON.stringify({ title: `${artists} song`, artists, album: 'An Album' }),
    startedAt: new Date(year, month, 10, hour).getTime(),
    msListened: 30 * 60_000,
    completed: true,
    source,
  });
  await writePlays(app, [
    play('Earlier Band', 0, 12),
    { ...play('Earlier Band', 0, 12), startedAt: new Date(year - 1, 5, 1, 12).getTime() },
    play('Night Owl', 2, 23),
    play('Night Owl', 3, 1),
    play('Night Owl', 4, 14, 'import:lastfm'),
  ]);

  await ui.evaluate(() => {
    window.location.hash = '#/rewind';
  });
  const view = ui.locator('[data-ui="rewind"]');
  await expect(view.getByRole('heading', { level: 1 })).toHaveText(`Rewind ${String(year)}`);
  const card = (id: string) => view.locator(`[data-ui="rewind-card"][data-card="${id}"]`);
  await expect(view.locator('[data-ui="rewind-card"]')).toHaveCount(4);
  await expect(card('hours')).toContainText('2hours of music');
  await expect(card('hours')).toContainText('across 4 plays');
  await expect(card('hours')).toContainText('Includes 1 play from imported history.');
  await expect(card('artists')).toContainText('Night Owl');
  await expect(card('discoveries')).toContainText('Night Owl');
  await expect(card('discoveries')).not.toContainText('Earlier Band');
  await expect(card('night')).toContainText('2plays between 11 pm and 4 am');
  await expect(card('night')).toContainText('Night Owl song');
  await expect(card('artists')).toHaveAccessibleName('Top artists');

  // Two exports into one folder: the second takes new names.
  const out = mkdtempSync(join(tmpdir(), 'nusic-e2e-rewind-'));
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, out);
  await view.getByRole('button', { name: 'Save as images…' }).click();
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Saved 4 Rewind images', {
    timeout: 20_000,
  });
  await ui.evaluate(
    (y) =>
      window.nusic.commands.dispatch({ id: 'rewind.export', args: { year: y }, origin: 'menu' }),
    year,
  );
  await expect.poll(() => readdirSync(out).length, { timeout: 20_000 }).toBe(8);
  for (const name of readdirSync(out)) {
    const png = readFileSync(join(realpathSync(out), name));
    expect(png.subarray(0, 8)).toEqual(
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    );
    // IHDR: 1080 × 1920, a story's size.
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1080, 1920]);
  }
  await app.close();
});
