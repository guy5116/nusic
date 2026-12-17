// Milestone 4.5 (phase-4-listening-library-tools.md): the built-in smart playlists, ratings from a
// song's menu and Loved with Ctrl+L, a smart playlist made in the rule editor, and a smart playlist
// updating when a song is played (exit criterion: "smart playlists update when play counts change").
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 12;

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let songs: number[];

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-smart-')), 'Music');
  const gen = spawnSync(
    process.execPath,
    [
      join(repo, 'node_modules/tsx/dist/cli.mjs'),
      'scripts/gen-library.ts',
      '--tracks',
      String(TRACKS),
      '--out',
      music,
    ],
    { cwd: repo, encoding: 'utf8' },
  );
  expect(gen.status, gen.stderr).toBe(0);
  app = await launch();
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await dispatch('library.addFolder', { mode: 'watched' });
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok ? r.value.tracks : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(TRACKS);
  const list = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'artist', desc: false } } }),
  );
  songs = list.ok ? list.value.ids : [];
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const go = (view: string): Promise<void> =>
  ui.evaluate((v) => {
    window.location.hash = `#/${v}`;
  }, view);
const sidebar = (): Locator => ui.getByRole('listbox', { name: 'Playlists' });
const rows = (): Locator => ui.locator('[data-ui="playlist-view"] [data-ui="track-row"]');
async function row(id: number): Promise<{ rating: number; loved: boolean; plays: number }> {
  const r = await ui.evaluate((i) => window.nusic.library.rows({ ids: [i] }), id);
  const got = r.ok ? r.value.rows[0] : undefined;
  return { rating: got?.rating ?? -1, loved: got?.loved ?? false, plays: got?.plays ?? -1 };
}

test('the built-in smart playlists are in the sidebar', async () => {
  await go('songs');
  const options = sidebar().getByRole('option');
  await expect(options).toHaveText([
    'Recently Added',
    'Most Played',
    'Never Played',
    'Rediscover',
    'Heavy Rotation',
  ]);
  await expect(sidebar().locator('[data-kind="smart"]')).toHaveCount(5);
  // Never Played holds the whole new library; Most Played nothing yet.
  await options.filter({ hasText: 'Never Played' }).click();
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Never Played');
  await expect(rows()).toHaveCount(TRACKS);
});

test('songs are rated from their menu and loved with Ctrl+L', async () => {
  await go('songs');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  await grid.getByRole('row').nth(1).click({ button: 'right' });
  const menu = ui.locator('[data-ui="context-menu"]');
  await menu.getByRole('menuitem', { name: 'Rating' }).click();
  await ui.getByRole('menuitem', { name: /4 stars/ }).click();
  await expect.poll(async () => (await row(songs[0] ?? 0)).rating).toBe(4);
  await expect(grid.getByRole('row').nth(1)).toContainText('★★★★☆');

  // Ctrl+L loves the playing song; the heart in the now-playing bar shows it.
  await dispatch('playback.playTrack', { trackId: songs[1] });
  const heart = ui.locator('[data-ui="now-playing-love"]');
  await expect(heart).toBeEnabled();
  await ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await ui.keyboard.press('Control+l');
  await expect(heart).toHaveAttribute('aria-pressed', 'true');
  expect((await row(songs[1] ?? 0)).loved).toBe(true);
  await heart.click();
  await expect(heart).toHaveAttribute('aria-pressed', 'false');
  expect((await row(songs[1] ?? 0)).loved).toBe(false);
});

test('a smart playlist made in the rule editor lists what its rules match, live', async () => {
  await ui.getByRole('button', { name: 'New smart playlist…' }).click();
  const editor = ui.locator('[data-ui="smart-editor"]');
  await editor.getByRole('textbox', { name: 'Name' }).fill('Four stars');
  const rule = editor.locator('[data-ui="smart-rule"]');
  await rule.getByRole('button', { name: /Field/ }).click();
  await ui.getByRole('option', { name: 'Rating (stars)' }).click();
  await rule.getByRole('button', { name: /Condition/ }).click();
  await ui.getByRole('option', { name: 'is at least' }).click();
  await rule.getByRole('textbox', { name: 'Value' }).fill('4');
  await expect(editor.locator('[data-ui="smart-count"]')).toHaveText('1 song matches right now');
  // A value out of range can't be saved.
  await rule.getByRole('textbox', { name: 'Value' }).fill('9');
  await expect(editor.getByRole('button', { name: 'Create' })).toBeDisabled();
  await rule.getByRole('textbox', { name: 'Value' }).fill('4');
  await editor.getByRole('button', { name: 'Create' }).click();

  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Four stars');
  await expect(sidebar().getByRole('option', { name: 'Four stars' })).toHaveAttribute(
    'data-kind',
    'smart',
  );
  await expect(rows()).toHaveCount(1);
  // Rating another song puts it in the open playlist.
  await dispatch('track.rate', { trackIds: [songs[5]], rating: 5 });
  await expect(rows()).toHaveCount(2);
  // A smart playlist takes no songs by hand, so "Add to playlist" doesn't offer it.
  await go('songs');
  await ui.getByRole('grid', { name: 'Songs' }).getByRole('row').nth(3).click({ button: 'right' });
  await ui
    .locator('[data-ui="context-menu"]')
    .getByRole('menuitem', { name: 'Add to playlist' })
    .click();
  await expect(ui.getByRole('menuitem', { name: 'New playlist…' })).toBeVisible();
  await expect(ui.getByRole('menuitem', { name: 'Four stars' })).toHaveCount(0);
  await ui.keyboard.press('Escape');
  await ui.keyboard.press('Escape');
});

test('Most Played updates when a song is played through', async () => {
  await sidebar().getByRole('option', { name: 'Most Played' }).click();
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Most Played');
  const before = await rows().count(); // the song loved above may have played through already
  expect((await row(songs[2] ?? 0)).plays).toBe(0);
  // The generated songs last a few seconds: played to the end, one counts as a play.
  await dispatch('queue.playContext', {
    source: { kind: 'tracks', name: '' },
    trackIds: [songs[2]],
    index: 0,
  });
  await expect.poll(async () => (await row(songs[2] ?? 0)).plays, { timeout: 20_000 }).toBe(1);
  await expect(rows()).toHaveCount(before + 1);
});
