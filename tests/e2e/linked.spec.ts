// Milestone 3.6 (phase-3 §3.6; ADR-210–217): following a channel's uploads makes a linked
// playlist whose page shows its link; Check now reads it again through the fake yt-dlp and adds
// what was uploaded since, and Stop syncing turns it back into a plain playlist. A downloaded
// song's menu shows where it came from, and Open source goes to the browser. Nothing here reaches
// the network: net.request fails, DNS answers from a table, the browser is stubbed.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { installFakeDeno, installFakeYtdlp, provideFfmpeg } from '../fixtures/fake-tools/install';
import { launch, uiWindow } from './launch';

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const opened = () => app.evaluate(() => (globalThis as { opened?: string[] }).opened ?? []);

test.beforeAll(async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-linked-'));
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  await installFakeYtdlp(userData);
  await installFakeDeno(userData);
  await provideFfmpeg(userData);
  app = await launch({ userData, env: { NUSIC_TEST_SPACING_MS: '0' } });
  await app.evaluate(({ app: a, dialog, net, shell }, dir) => {
    const g = globalThis as { opened?: string[] };
    g.opened = [];
    shell.openExternal = (url: string) => {
      g.opened?.push(url);
      return Promise.resolve();
    };
    net.request = () => {
      throw new Error('no network in tests');
    };
    // The legal notice's first button: I understand.
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    const dns = process.getBuiltinModule('node:dns/promises');
    dns.lookup = (() =>
      Promise.resolve([{ address: '207.241.224.2', family: 4 }])) as unknown as typeof dns.lookup;
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
    a.setPath('music', dir);
  }, music);
  ui = await uiWindow(app);
  expect((await dispatch('library.addFolder', { mode: 'managed' })).ok).toBe(true);
});

test.afterAll(async () => {
  await app.close();
});

test('following a channel: its playlist checks for new uploads, and can stop', async () => {
  expect(
    (await dispatch('import.follow', { url: 'https://www.youtube.com/@nusic-linked' })).ok,
  ).toBe(true);
  // The new playlist opens, following what the channel uploads from now on.
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Night Owl');
  const bar = ui.locator('[data-ui="playlist-link"]');
  await expect(bar).toHaveAttribute('data-state', 'on');
  await expect(bar).toContainText('Following new uploads on YouTube');
  await expect(ui.locator('[data-ui="playlist-empty"]')).toBeVisible();
  await expect(
    ui.locator('[data-ui="sidebar"]').getByRole('option', { name: 'Night Owl' }),
  ).toBeVisible();

  // Two uploads since: both join, newest last; the three seen before don't.
  await bar.getByRole('button', { name: 'Check now' }).click();
  const rows = ui.getByRole('grid', { name: 'Night Owl' }).getByRole('row');
  await expect(rows.filter({ hasText: 'Fifth Avenue' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'Fourth Light' })).toHaveCount(1);
  await expect(rows.filter({ hasText: 'First Light' })).toHaveCount(0);
  await expect(ui.locator('[data-ui="notices"]')).toContainText('“Night Owl”: 2 new uploads.');

  // Stopped, it stays as it is, and offers to follow again.
  await bar.getByRole('button', { name: 'Stop syncing' }).click();
  await expect(bar).toHaveAttribute('data-state', 'off');
  await expect(bar.getByRole('button', { name: 'Follow new uploads' })).toBeVisible();
  await expect(rows.filter({ hasText: 'Fourth Light' })).toHaveCount(1);
});

test('a downloaded song shows where it came from, and opens its source', async () => {
  test.setTimeout(120_000);
  const url = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';
  expect((await dispatch('downloads.start', { url })).ok).toBe(true);
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.downloads.list({}));
        return r.ok ? r.value.jobs.map((j) => j.status) : [];
      },
      { timeout: 60_000 },
    )
    .toEqual(['done']);
  await ui.evaluate(() => {
    location.hash = '#/songs';
  });
  const row = ui
    .getByRole('grid', { name: 'Songs' })
    .getByRole('row')
    .filter({ hasText: 'Prelude Op. 28 no. 14' });
  await row.click({ button: 'right' });
  await ui
    .locator('[data-ui="context-menu"]')
    .getByRole('menuitem', { name: 'Where it came from…' })
    .click();
  const dialog = ui.locator('[data-ui="source-dialog"]');
  const facts = dialog.locator('[data-ui="source-facts"]');
  await expect(facts).toContainText('archive.org');
  await expect(facts).toContainText('Downloaded from a link');
  await expect(facts).toContainText('yt-dlp 2026.12.12');
  await dialog.getByRole('button', { name: 'Open source' }).click();
  await expect.poll(opened).toHaveLength(1);
  expect(new URL((await opened())[0] ?? '').host).toBe('archive.org');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});
