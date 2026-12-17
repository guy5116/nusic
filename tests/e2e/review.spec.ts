// The review queue (phase-3 §3.3) against the fake yt-dlp, which answers an import's searches from
// synthetic candidates (tests/fixtures/candidates.ts): the keyboard flow (1–5 pick, Enter accept,
// N next, S skip, P preview), the bulk skip with its undo, search again, and an accepted song
// downloading into its ghost row. Nothing reaches the network: net.request is replaced, so the
// thumbnails fail to placeholders, and DNS answers from a table.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { reviewPages } from '../fixtures/candidates';
import { installFakeDeno, installFakeYtdlp, provideFfmpeg } from '../fixtures/fake-tools/install';
import { csv, songs } from '../fixtures/playlists';
import { engineWindow, launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;
let userData: string;

test.beforeEach(async () => {
  userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  await installFakeYtdlp(userData);
  await installFakeDeno(userData);
  await provideFfmpeg(userData);
  app = await launch({ userData, env: { NUSIC_TEST_SPACING_MS: '0' } });
  await app.evaluate(({ app: a, dialog, net }, dir) => {
    net.request = () => {
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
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
const songRows = (): Locator => ui.locator('[data-ui="review-song"]');
const shown = (): Locator => ui.locator('[data-ui="review-source-title"]');
const cards = (): Locator => ui.locator('[data-ui="review-candidate"]');

/** Imports four made-up songs looking on YouTube: three to review, one not found. */
async function importFour(): Promise<{ titles: string[]; playlist: number }> {
  const list = songs(4, 11);
  mkdirSync(join(userData, 'toolhome'), { recursive: true });
  writeFileSync(
    join(userData, 'toolhome', 'searches.json'),
    JSON.stringify(reviewPages(list, 'nusic-match')),
  );
  const file = join(userData, 'Night Drive.csv');
  writeFileSync(file, csv(list));
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);
  await ui.evaluate(async () => {
    await window.nusic.commands.dispatch({ id: 'import.chooseFile', args: {}, origin: 'menu' });
    const listed = await window.nusic.imports.list({});
    const token = listed.ok ? listed.value.draft?.token : undefined;
    await window.nusic.commands.dispatch({
      id: 'import.start',
      args: { token, search: true },
      origin: 'menu',
    });
  });
  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  const session = ui.locator('[data-ui="import-session"]');
  await expect(session).toHaveAttribute('data-state', 'done', { timeout: 30_000 });
  await expect(session).toContainText('3 to review · 1 not found');
  const listed = await ui.evaluate(() => window.nusic.imports.list({}));
  const playlist = (listed.ok && listed.value.sessions[0]?.playlistId) || 0;
  return { titles: list.map((s) => s.title), playlist };
}

test('the keyboard reviews songs: pick, accept, next, skip, and the accepted one downloads', async () => {
  const { titles, playlist } = await importFour();
  const [first, second, third, fourth] = titles;
  await ui.locator('[data-ui="import-review"]').click();
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toMatch(/^#\/review\/.+/u);
  await expect(songRows()).toHaveCount(4);
  await expect(shown()).toHaveText(first ?? '');
  await expect(cards()).toHaveCount(4);
  await expect(cards().first()).toHaveAttribute('data-state', 'picked');
  await expect(cards().nth(2).locator('[data-ui="review-why"]')).toContainText('Bracket says live');

  // 2 picks the official video; Enter accepts it and the next song shows.
  await ui.keyboard.press('2');
  await expect(cards().nth(1)).toHaveAttribute('data-state', 'picked');
  await ui.keyboard.press('Enter');
  await expect(shown()).toHaveText(second ?? '');
  await expect(songRows()).toHaveCount(3);
  // N moves on without deciding; S skips (and doesn't shuffle).
  await ui.keyboard.press('n');
  await expect(shown()).toHaveText(third ?? '');
  await ui.keyboard.press('s');
  await expect(shown()).toHaveText(fourth ?? '');
  await expect(songRows()).toHaveCount(2);
  const shuffle = await ui.evaluate(async () => {
    const r = await window.nusic.player.snapshot({});
    return r.ok && r.value.shuffle;
  });
  expect(shuffle).toBe(false);

  // The accepted song downloads with the session's matched songs, into its ghost row.
  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  const session = ui.locator('[data-ui="import-session"]');
  await expect(session).toContainText('1 found · 1 to review · 1 not found');
  await session.getByRole('button', { name: 'Download 1 matched song' }).click();
  await expect(session).toContainText('1 downloaded', { timeout: 30_000 });
  expect(runs('resolve').at(-1)).toContain('-- https://www.youtube.com/watch?v=nusic-match');
  const got = await ui.evaluate((id) => window.nusic.playlists.get({ id }), playlist);
  expect(got.ok && got.value.playlist?.trackIds.map((t) => t !== null)).toEqual([
    true,
    false,
    false,
    false,
  ]);
});

test('bulk skip undoes, search again asks YouTube once, and P previews the pick', async () => {
  const { titles } = await importFour();
  await ui.evaluate(() => {
    window.location.hash = '#/review';
  });
  await expect(songRows()).toHaveCount(4);
  await ui.locator('[data-ui="review-skip-missing"]').click();
  await expect(songRows()).toHaveCount(3);
  const undo = ui.locator('[data-ui="notice-undo"]');
  await undo.click();
  await expect(songRows()).toHaveCount(4);

  // Search again: the user's words, one search; nothing answers, so the candidates stay.
  const searches = runs('search').length;
  const field = ui.locator('[data-ui="review-search"] input');
  await field.fill('night drive live at the harbor');
  await field.press('Enter');
  await expect(ui.locator('[data-ui="review-error"]')).toHaveText('Nothing found for that search.');
  expect(runs('search')).toHaveLength(searches + 1);
  expect(runs('search').at(-1)).toContain('ytsearch10:night drive live at the harbor');
  await expect(cards()).toHaveCount(4);
  await expect(shown()).toHaveText(titles[0] ?? '');

  // Typing in the field never ran a review key; P previews the picked candidate.
  const engine = await engineWindow(app);
  await ui.locator('[data-ui="review-view"]').focus();
  await ui.keyboard.press('p');
  const button = cards().first().locator('[data-ui="review-preview"]');
  await expect(button).toHaveAttribute('data-state', 'playing', { timeout: 30_000 });
  expect(runs('download').at(-1)).toContain('--download-sections');
  await ui.keyboard.press('p');
  await expect(button).toHaveAttribute('data-state', 'idle');
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().preview.paused))
    .toBe(true);
});
