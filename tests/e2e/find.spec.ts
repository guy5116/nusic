// Find music (phase-2 §2.6) against the fake yt-dlp, which replays a search captured from the
// real one (ok.search, ADR-144), and an import's songs looked for on the same search (3.2), from
// synthetic candidates (tests/fixtures/candidates.ts, ADR-165). Nothing reaches the network:
// net.request is replaced so any attempt is recorded and fails (the thumbnails), and DNS answers
// from a table.
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { APP_NAME } from '../../src/shared/constants';
import { plan } from '../fixtures/candidates';
import { installFakeDeno, installFakeYtdlp, provideFfmpeg } from '../fixtures/fake-tools/install';
import { csv, songs } from '../fixtures/playlists';
import { engineWindow, launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;
let userData: string;
let music: string;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  await installFakeYtdlp(userData);
  await installFakeDeno(userData);
  await provideFfmpeg(userData);
  app = await launch({ userData, env: { NUSIC_TEST_SPACING_MS: '0' } });
  await app.evaluate(({ app: a, dialog, net }, dir) => {
    const seen = { requests: [] as string[], dialogs: [] as string[] };
    (globalThis as { seen?: typeof seen }).seen = seen;
    net.request = (opts) => {
      seen.requests.push(typeof opts === 'string' ? opts : String(opts.url));
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = (...args: unknown[]) => {
      seen.dialogs.push((args.at(-1) as { message: string }).message);
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
    const dns = process.getBuiltinModule('node:dns/promises');
    dns.lookup = (() =>
      Promise.resolve([{ address: '142.250.0.1', family: 4 }])) as unknown as typeof dns.lookup;
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
    a.setPath('music', dir);
  }, music);
  ui = await uiWindow(app);
  const added = await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'managed' },
      origin: 'menu',
    }),
  );
  expect(added.ok).toBe(true);
});

test.afterEach(async () => {
  await app.close();
});

/** yt-dlp runs of this mode ('search', 'resolve', 'download'), from the fake's log. */
const runs = (mode: string): string[] => {
  const file = join(userData, 'toolhome', 'fake-yt-dlp.log');
  return existsSync(file)
    ? readFileSync(file, 'utf8')
        .trim()
        .split('\n')
        .filter((l) => l.split(' ')[1] === mode)
    : [];
};
const cards = (): Locator => ui.locator('[data-ui="find-card"]');
const field = (): Locator => ui.locator('[data-ui="find-field"] input');

/** Opens Find music from the keyboard and searches for `query`. */
async function find(query: string): Promise<void> {
  await ui.keyboard.press('Control+Shift+F');
  await expect(field()).toBeFocused();
  await ui.keyboard.type(query);
  // Typing alone contacts nothing (ADR-140).
  await ui.waitForTimeout(300);
  expect(runs('search')).toEqual([]);
  await ui.keyboard.press('Enter');
  await expect(cards()).toHaveCount(20, { timeout: 30_000 });
}

test('Find music searches only when asked, songs first, each labelled', async () => {
  await find('daft punk get lucky');
  expect(runs('search')).toHaveLength(1);
  const first = cards().first();
  await expect(first).toContainText('Get Lucky (feat. Pharrell Williams and Nile Rodgers)');
  await expect(first).toContainText('Daft Punk, Pharrell Williams · 6:10');
  await expect(first.locator('[data-ui="find-badge"]')).toHaveText(['Song']);
  await expect(
    cards().filter({ hasText: 'Radio Edit' }).locator('[data-ui="find-badge"]'),
  ).toHaveText(['Song', 'Other version']);
  await expect(cards().last().locator('[data-ui="find-badge"]').first()).toHaveText('Video');
  // The same search again is answered from the session's cache.
  await ui.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(cards()).toHaveCount(20);
  expect(runs('search')).toHaveLength(1);
  // Thumbnails were asked of YouTube's image host only, through the net client.
  const seen = await app.evaluate(
    () => (globalThis as unknown as { seen: { requests: string[] } }).seen,
  );
  expect(seen.requests.every((u) => u.startsWith('https://i.ytimg.com/'))).toBe(true);
  // find.open with a query fills the field and leaves the searching to the user (ADR-140).
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'find.open',
      args: { query: 'radiohead' },
      origin: 'palette',
    }),
  );
  await expect(field()).toHaveValue('radiohead');
  await expect(field()).toBeFocused();
  await ui.waitForTimeout(300);
  expect(runs('search')).toHaveLength(1);
});

test('Download hands a result to the import sheet, which queues it', async () => {
  await find('daft punk get lucky');
  await cards().first().getByRole('button', { name: 'Download…' }).click();
  const sheet = ui.locator('[data-ui="import-sheet"]');
  const card = sheet.locator('[data-ui="import-card"]');
  await expect(card).toHaveAttribute('data-state', 'ready', { timeout: 30_000 });
  expect(runs('resolve').at(-1)).toContain('-- https://www.youtube.com/watch?v=4D7u5KF7SP8');
  await sheet.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(sheet.locator('[data-ui="download-job"]')).toHaveAttribute('data-state', 'done', {
    timeout: 60_000,
  });
  const files = readdirSync(join(music, APP_NAME), { recursive: true, encoding: 'utf8' });
  expect(files.filter((f) => f.endsWith('.mp3'))).toHaveLength(1);
  const jobs = await ui.evaluate(() => window.nusic.downloads.list({}));
  expect(jobs.ok && jobs.value.jobs.map((j) => j.url)).toEqual([
    'https://www.youtube.com/watch?v=4D7u5KF7SP8',
  ]);
});

test('a preview plays a clip on the preview deck, ducking the mix, until stopped', async () => {
  const engine = await engineWindow(app);
  await find('daft punk get lucky');
  const button = cards().first().locator('[data-ui="find-preview"]');
  await button.click();
  await expect(button).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  const playing = await engine.evaluate(() => window.nusicEngineDebug.state());
  expect(playing.preview.paused).toBe(false);
  expect(playing.preview.src).toMatch(/^nusic-media:\/\/preview\/[0-9a-f]{32}$/u);
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().mix))
    .toBeLessThan(0.5);
  expect(runs('download').at(-1)).toContain('--download-sections *30-45');
  await button.click();
  await expect(button).toHaveAttribute('data-state', 'idle');
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().preview.paused))
    .toBe(true);
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().mix))
    .toBeGreaterThan(0.95);
});

test('an import looks for the songs it lacks, and downloads the matched one into its row', async () => {
  // Not found (nothing answers), found (its ISRC finds the art track), to review (8 s longer).
  const list = songs(3, 3);
  mkdirSync(join(userData, 'toolhome'), { recursive: true });
  writeFileSync(join(userData, 'toolhome', 'searches.json'), JSON.stringify(plan(list).searches));
  const file = join(userData, 'Road Trip.csv');
  writeFileSync(file, csv(list));
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);
  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  await ui.getByRole('button', { name: 'Choose a file…' }).click();
  const draft = ui.locator('[data-ui="import-draft"]');
  const label = 'Look for the songs you don’t have on YouTube';
  await expect(draft.getByRole('checkbox', { name: label })).not.toBeChecked();
  await draft.getByText(label).click();
  await expect(draft.getByRole('checkbox', { name: label })).toBeChecked();
  await draft.getByRole('button', { name: 'Import', exact: true }).click();
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toMatch(/^#\/playlist\/\d+$/u);
  const playlist = Number((await ui.evaluate(() => window.location.hash)).split('/').pop());

  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  const session = ui.locator('[data-ui="import-session"]');
  await expect(session).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await expect(session).toContainText('1 found · 1 to review · 1 not found');
  expect(runs('search')).toHaveLength(3 + 1 + 2); // up to three searches each, until one fits
  await session.getByRole('button', { name: 'Download 1 matched song' }).click();
  await expect(session).toContainText('1 downloaded · 1 to review · 1 not found', {
    timeout: 30_000,
  });
  await expect(session.getByRole('button', { name: /Download/u })).toHaveCount(0);
  const got = await ui.evaluate((id) => window.nusic.playlists.get({ id }), playlist);
  expect(got.ok && got.value.playlist?.trackIds.map((t) => t !== null)).toEqual([
    false,
    true,
    false,
  ]);
});
