// Milestone 4.8 (phase-4 §4.8): the Library Doctor finds one of each problem in a watched folder,
// and each fix shows a preview, asks natively before it touches a file there, and is undone from
// its notice. The OS trash is stubbed: the test never touches the real one.
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { probeFile } from '../../src/utility/probe-core';
import { doctorLibrary, GONE } from '../fixtures/doctor';
import { provideFfmpeg } from '../fixtures/fake-tools/install';
import { launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;
let music: string;

const count = async (id: string): Promise<number> => {
  const s = await ui.evaluate(() => window.nusic.doctor.summary({}));
  return s.ok ? (s.value.counts.find((c) => c.id === id)?.count ?? -1) : -1;
};
const badge = (id: string) => ui.locator(`[data-ui="doctor-check"][data-check="${id}"]`);
const notices = () => ui.locator('[data-ui="notices"]');

test.beforeAll(async () => {
  test.setTimeout(120_000);
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-doctor-')), 'Music');
  doctorLibrary(music);
  await provideFfmpeg(userData);
  app = await launch({ userData });
  ui = await uiWindow(app);
  await app.evaluate(({ dialog, shell }, folder) => {
    const g = globalThis as { asked?: string[]; trashed?: string[] };
    g.asked = [];
    g.trashed = [];
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    dialog.showMessageBox = (...args: unknown[]) => {
      g.asked?.push((args.at(-1) as { detail?: string }).detail ?? '');
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
    shell.trashItem = (path) => {
      g.trashed?.push(path);
      return Promise.resolve();
    };
  }, music);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok ? r.value.tracks : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(11);
  rmSync(join(music, GONE));
  await ui.evaluate(() => {
    location.hash = '#/doctor';
  });
  // The analyzer measures clipping and the high band; the watcher sees the file go.
  await expect.poll(() => count('missing'), { timeout: 30_000 }).toBe(1);
  await expect.poll(() => count('clipping'), { timeout: 60_000 }).toBe(1);
  await expect.poll(() => count('transcode'), { timeout: 60_000 }).toBe(1);
});

test.afterAll(async () => {
  await app.close();
});

test('lists one of each problem, read from the files without changing them', async () => {
  for (const id of ['duplicates', 'similar', 'albumArtist', 'seekHeader'])
    await expect(badge(id).locator('span').last()).toHaveText('1');
  await badge('transcode').click();
  const finding = ui.locator('[data-ui="doctor-finding"]');
  await expect(finding).toHaveCount(1);
  await expect(finding).toContainText('Static');
  await finding.locator('[data-ui="doctor-spectrum-show"]').click();
  const img = ui.locator('[data-ui="doctor-spectrum"] img');
  await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBe(800);
  expect(await app.evaluate(() => (globalThis as { asked?: string[] }).asked)).toEqual([]);
});

test('moves a duplicate to the trash after its preview and a native yes, and undoes', async () => {
  await badge('duplicates').click();
  const copies = ui.locator('[data-ui="doctor-copy"]');
  await expect(copies).toHaveCount(2);
  // Keep the second copy instead of the proposal.
  await copies.nth(1).click();
  await expect(copies.nth(1)).toHaveAttribute('data-state', 'keep');
  await ui.locator('[data-ui="doctor-fix"]').click();
  const preview = ui.locator('[data-ui="doctor-preview"]');
  await expect(preview).toContainText('keeping');
  await preview.locator('[data-ui="doctor-preview-fix"]').click();
  await expect(notices()).toContainText('Moved 1 file to the trash.');
  await expect(badge('duplicates').locator('span').last()).toHaveText('0');
  const g = await app.evaluate(
    () => globalThis as unknown as { asked: string[]; trashed: string[] },
  );
  expect(g.trashed).toHaveLength(1);
  // By real path: Windows CI's temp dir is an 8.3 short name, and the app reports the long one.
  const rel = relative(realpathSync.native(music), g.trashed[0] ?? '').replaceAll('\\', '/');
  expect(g.asked.at(-1)).toContain(rel);

  await notices().getByRole('button', { name: 'Undo' }).last().click();
  await expect(notices()).toContainText('Put 1 song back in the library');
  await expect(badge('duplicates').locator('span').last()).toHaveText('1');
});

test('adds a seek header to an MP3 and undo takes it out byte for byte', async () => {
  const file = join(music, 'Seek/Long Drive.mp3');
  const bytes = readFileSync(file);
  await badge('seekHeader').click();
  await ui.locator('[data-ui="doctor-fix"]').click();
  await expect(ui.locator('[data-ui="doctor-preview"]')).toContainText('Seek/Long Drive.mp3');
  await ui.locator('[data-ui="doctor-preview-fix"]').click();
  await expect(notices()).toContainText('Added a seek header to 1 MP3.', { timeout: 30_000 });
  const after = await probeFile({ id: 1, path: file, within: music }, false);
  expect(after.ok && after.mp3?.header).toBe('xing');
  await expect(badge('seekHeader').locator('span').last()).toHaveText('0');

  await notices().getByRole('button', { name: 'Undo' }).last().click();
  await expect(notices()).toContainText('Took the seek header out of 1 MP3.', { timeout: 30_000 });
  expect(readFileSync(file).equals(bytes)).toBe(true);
  await expect(badge('seekHeader').locator('span').last()).toHaveText('1');
});

test('sets a finding aside, and shows it again', async () => {
  await badge('missing').click();
  await ui.locator('[data-ui="doctor-ignore"]').click();
  await expect(badge('missing').locator('span').last()).toHaveText('0');
  await ui.locator('[data-ui="doctor-unignore"]').click();
  await expect(badge('missing').locator('span').last()).toHaveText('1');
});

test('writes names from a file name and one album artist through the tag editor', async () => {
  // Untagged: the FLAC gets its artist and title from its name; the WAV and the MP3 whose name
  // gives no artist have no fix.
  await expect.poll(() => count('untagged')).toBe(3);
  await badge('untagged').click();
  await expect(ui.locator('[data-ui="doctor-finding"]', { hasText: 'Field Notes' })).toContainText(
    'can’t write tags into this kind of file',
  );
  await ui.locator('[data-ui="doctor-fix"]').click();
  const preview = ui.locator('[data-ui="doctor-preview"]');
  await expect(preview).toContainText('Untagged/Low Tide - Paper Boats.flac');
  await expect(preview).not.toContainText('Field Notes');
  await preview.locator('[data-ui="doctor-preview-fix"]').click();
  await expect(notices()).toContainText('Saved the tags of 1 file', { timeout: 20_000 });
  await expect.poll(() => count('untagged'), { timeout: 20_000 }).toBe(2);
  await expect(badge('untagged').locator('span').last()).toHaveText('2');

  // The split album: the song with the other album artist gets the one chosen.
  await badge('albumArtist').click();
  await ui.locator('[data-ui="doctor-fix"]').click();
  await expect(preview).toContainText('Velvet Orbit');
  await preview.locator('[data-ui="doctor-preview-fix"]').click();
  await expect.poll(() => count('albumArtist'), { timeout: 20_000 }).toBe(0);
  await expect(badge('albumArtist').locator('span').last()).toHaveText('0');
});
