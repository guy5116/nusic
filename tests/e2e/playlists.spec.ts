// Milestone 1.6 (phase-1-library-playback.md): playlists over a scanned library. Created,
// renamed, reordered and deleted in the sidebar; songs added by menu and by drag; items
// reordered by keyboard and drag; undo; Up Next saved as a playlist; M3U8 export.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 40;

// Each test builds on the playlists the one before made.
test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let base: string;
let music: string;
let songs: number[];

test.beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'nusic-e2e-playlists-'));
  music = join(base, 'Music');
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
  // This spec is about playlists made by hand: the built-in smart ones (ADR-262) would push them
  // below the fold of the sidebar's short list.
  await answer(0);
  for (const p of await playlists()) await dispatch('playlist.delete', { id: p.id });
  await expect.poll(async () => (await playlists()).length).toBe(0);
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

async function playlists(): Promise<{ id: number; name: string; count: number }[]> {
  const r = await ui.evaluate(() => window.nusic.playlists.list({}));
  return r.ok ? r.value.playlists : [];
}
async function tracksOf(name: string): Promise<(number | null)[]> {
  const p = (await playlists()).find((x) => x.name === name);
  if (!p) return [];
  const r = await ui.evaluate((id) => window.nusic.playlists.get({ id }), p.id);
  return r.ok ? (r.value.playlist?.trackIds ?? []) : [];
}
async function go(view: string): Promise<void> {
  await ui.evaluate((v) => {
    window.location.hash = `#/${v}`;
  }, view);
}
/** Answers the next native question (delete confirmation): 0 is yes. */
async function answer(response: number): Promise<void> {
  await app.evaluate(({ dialog }, r) => {
    dialog.showMessageBox = () => Promise.resolve({ response: r, checkboxChecked: false });
  }, response);
}
/** A drag by hand, with more than one dragover on the target (see browse.spec.ts). */
/**
 * Drags to a point on `to`. With `into`, songs dropped onto a playlist: the list marks that row
 * (`data-drop="into"`) a few moves late on a slow machine, so keep moving over it for up to about
 * 3 s until it has. Best effort: on Windows CI the mark never showed, so drop anyway and let the
 * test's own check decide.
 */
async function drag(from: Locator, to: Locator, opts: { into?: boolean } = {}): Promise<void> {
  const want = opts.into ? 'into' : 'after';
  let seen: string | null = null;
  // On a busy machine a drag can start late or not at all: released only once the row shows the
  // drop, else canceled with Escape and tried again.
  for (let attempt = 0; attempt < 3; attempt++) {
    await to.scrollIntoViewIfNeeded();
    await from.hover();
    await ui.mouse.down();
    // A few pixels on the source first, so the native drag has started before the long move.
    const start = await from.boundingBox();
    if (start) {
      await ui.mouse.move(start.x + start.width / 2, start.y + start.height / 2 + 6, { steps: 3 });
      await new Promise((r) => setTimeout(r, 150));
    }
    const box = await to.boundingBox();
    if (!box) throw new Error('no drop target');
    // Into: the middle of the row. Otherwise after it: well inside its lower half, since a point
    // just past the middle can land in the upper half once the drop line shifts the rows.
    const y = box.y + box.height * (opts.into ? 0.5 : 0.75);
    await ui.mouse.move(box.x + box.width / 2, y, { steps: 8 });
    for (let i = 0; i < 20; i++) {
      await ui.mouse.move(box.x + box.width / 2 + (i % 3), y + 1);
      seen = await to.getAttribute('data-drop');
      if (seen === want) {
        await ui.mouse.up();
        return;
      }
      await new Promise((r) => setTimeout(r, 100));
    }
    await ui.keyboard.press('Escape');
    await ui.mouse.up();
  }
  throw new Error(`the drop never showed "${want}" (last: ${String(seen)})`);
}

const sidebar = (): Locator => ui.getByRole('listbox', { name: 'Playlists' });
/** Ctrl+Z is the undo key outside text fields: nothing focused here. */
const blur = (): Promise<void> =>
  ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });

test('playlists are created, renamed, reordered and deleted in the sidebar, and come back', async () => {
  await go('songs');
  await ui.getByRole('button', { name: 'New playlist…' }).click();
  const dialog = ui.locator('[data-ui="playlist-name-dialog"]');
  await dialog.getByLabel('Name').fill('Road trip');
  await dialog.getByRole('button', { name: 'Create' }).click();
  await expect(sidebar().getByRole('option', { name: 'Road trip' })).toBeVisible();
  // Creating opens the new playlist.
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Road trip');
  await expect(ui.locator('[data-ui="playlist-empty"]')).toBeVisible();

  // An unnamed playlist gets a fresh name; the palette's command does the same.
  await ui.getByRole('button', { name: 'New playlist…' }).click();
  await dialog.getByRole('button', { name: 'Create' }).click();
  await dispatch('playlist.create');
  await expect(sidebar().getByRole('option')).toHaveText([
    'Road trip',
    'New playlist',
    'New playlist 2',
  ]);

  // F2 renames the focused playlist; the dialog starts with its name.
  await sidebar().getByRole('option', { name: 'New playlist', exact: true }).click();
  await ui.keyboard.press('F2');
  await expect(dialog.getByLabel('Name')).toHaveValue('New playlist');
  await dialog.getByLabel('Name').fill('Night drive');
  await ui.keyboard.press('Enter');
  await expect(sidebar().getByRole('option', { name: 'Night drive' })).toBeVisible();

  // Alt+Up moves it above Road trip, and focus stays on it.
  await sidebar().getByRole('option', { name: 'Night drive' }).focus();
  await ui.keyboard.press('Alt+ArrowUp');
  await expect(sidebar().getByRole('option')).toHaveText([
    'Night drive',
    'Road trip',
    'New playlist 2',
  ]);
  await expect(sidebar().getByRole('option', { name: 'Night drive' })).toBeFocused();
  // Dragging one playlist onto the lower half of another puts it after that one.
  await drag(
    sidebar().getByRole('option', { name: 'New playlist 2' }),
    sidebar().getByRole('option', { name: 'Night drive' }),
  );
  await expect(sidebar().getByRole('option')).toHaveText([
    'Night drive',
    'New playlist 2',
    'Road trip',
  ]);

  // Delete asks first: no keeps it, yes deletes it and offers Undo.
  await answer(1);
  await sidebar().getByRole('option', { name: 'New playlist 2' }).focus();
  await ui.keyboard.press('Delete');
  await ui.waitForTimeout(300);
  await expect(sidebar().getByRole('option', { name: 'New playlist 2' })).toBeVisible();
  await answer(0);
  await ui.keyboard.press('Delete');
  await expect(sidebar().getByRole('option', { name: 'New playlist 2' })).toHaveCount(0);
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Deleted the playlist “New playlist 2”',
  );
  // Ctrl+Z brings it back in its place.
  await blur();
  await ui.keyboard.press('Control+z');
  await expect(sidebar().getByRole('option')).toHaveText([
    'Night drive',
    'New playlist 2',
    'Road trip',
  ]);
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Undid the last change to “New playlist 2”',
  );
});

test('songs are added from their menu and by dragging a selection onto a sidebar playlist', async () => {
  await go('songs');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  await grid.getByRole('row').nth(1).click({ button: 'right' });
  const menu = ui.locator('[data-ui="context-menu"]');
  await menu.getByRole('menuitem', { name: 'Add to playlist' }).click();
  await ui.getByRole('menuitem', { name: 'Road trip' }).click();
  await expect.poll(() => tracksOf('Road trip')).toEqual(songs.slice(0, 1));
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Added 1 song to “Road trip”');

  // Several selected songs dragged onto a playlist in the sidebar.
  await grid.getByRole('row').nth(2).click();
  await grid
    .getByRole('row')
    .nth(4)
    .click({ modifiers: ['Shift'] });
  await expect(grid.locator('[role="row"][aria-selected="true"]')).toHaveCount(3);
  await drag(grid.getByRole('row').nth(3), sidebar().getByRole('option', { name: 'Road trip' }), {
    into: true,
  });
  await expect.poll(() => tracksOf('Road trip')).toEqual(songs.slice(0, 4));
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Added 3 songs to “Road trip”');

  // "New playlist…" in the menu makes a playlist of the selection.
  await grid.getByRole('row').nth(5).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Add to playlist' }).click();
  await ui.getByRole('menuitem', { name: 'New playlist…' }).click();
  const dialog = ui.locator('[data-ui="playlist-name-dialog"]');
  await dialog.getByLabel('Name').fill('One song');
  await ui.keyboard.press('Enter');
  await expect.poll(() => tracksOf('One song')).toEqual(songs.slice(4, 5));
});

test('a playlist reorders by keyboard and drag, removes with Delete, and undoes', async () => {
  const p = (await playlists()).find((x) => x.name === 'Road trip');
  if (!p) throw new Error('no playlist');
  await go(`playlist/${String(p.id)}`);
  const grid = ui.getByRole('grid', { name: 'Road trip' });
  const [a, b, c, d] = songs;
  await expect(grid.getByRole('row')).toHaveCount(5); // the header and four songs
  // The database changes before the grid redraws, and the next key or click reads the grid:
  // wait for the selection (kept by track) to show at its new row first.
  const selectedAt = (rowIndex: number) =>
    expect(grid.locator('[role="row"][aria-selected="true"]').first()).toHaveAttribute(
      'aria-rowindex',
      String(rowIndex),
    );

  // Alt+Down moves the focused song one place down, and focus follows it.
  await grid.getByRole('row').nth(1).click();
  await ui.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => tracksOf('Road trip')).toEqual([b, a, c, d]);
  await expect(grid.getByRole('row').nth(2)).toBeFocused();

  // Two selected songs move together, past the song above the first of them.
  await grid.getByRole('row').nth(3).click();
  await grid
    .getByRole('row')
    .nth(4)
    .click({ modifiers: ['Shift'] });
  await ui.keyboard.press('Alt+ArrowUp');
  await expect.poll(() => tracksOf('Road trip')).toEqual([b, c, d, a]);
  await selectedAt(3);
  await ui.keyboard.press('Alt+ArrowDown');
  await expect.poll(() => tracksOf('Road trip')).toEqual([b, a, c, d]);
  await selectedAt(4);

  // Dragging the last song onto the top half of the first puts it first.
  await grid.getByRole('row').nth(4).click(); // only that one selected
  await grid
    .getByRole('row')
    .nth(4)
    .dragTo(grid.getByRole('row').nth(1), { targetPosition: { x: 40, y: 4 } });
  await expect.poll(() => tracksOf('Road trip')).toEqual([d, b, a, c]);
  await selectedAt(2);

  await grid.getByRole('row').nth(2).click();
  await grid
    .getByRole('row')
    .nth(3)
    .click({ modifiers: ['Shift'] });
  await ui.keyboard.press('Delete');
  await expect.poll(() => tracksOf('Road trip')).toEqual([d, c]);
  const notice = ui.locator('[data-ui="notices"]');
  await expect(notice).toContainText('Removed 2 songs from “Road trip”');
  // The notice's Undo puts them back where they were.
  await expect(notice.getByRole('button', { name: 'Undo' })).toHaveCount(1); // the newest only
  await notice
    .getByRole('status')
    .filter({ hasText: 'Removed 2 songs' })
    .getByRole('button', { name: 'Undo' })
    .click();
  await expect.poll(() => tracksOf('Road trip')).toEqual([d, b, a, c]);
  // Ctrl+Z steps further back: before the drag.
  await blur();
  await ui.keyboard.press('Control+z');
  await expect.poll(() => tracksOf('Road trip')).toEqual([b, a, c, d]);
});

test('the playlist channels refuse malformed input', async () => {
  const r = await ui.evaluate(() =>
    (window.nusic.playlists.get as (x: unknown) => Promise<unknown>)({ id: -1 }),
  );
  expect(r).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
});

test('Up Next is saved as a playlist from its panel', async () => {
  const picked = songs.slice(10, 15);
  await dispatch('queue.playContext', {
    source: { kind: 'tracks', name: '' },
    trackIds: picked,
    index: 0,
  });
  await dispatch('playback.pause');
  const panel = ui.locator('[data-ui="right-panel"]');
  if (!(await panel.isVisible())) await dispatch('view.toggleQueue');
  await panel.getByRole('button', { name: 'Save as playlist' }).click();
  const dialog = ui.locator('[data-ui="playlist-name-dialog"]');
  await expect(dialog.getByLabel('Name')).toHaveValue(/^Up Next, /);
  await dialog.getByLabel('Name').fill('Saved queue');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect.poll(() => tracksOf('Saved queue')).toEqual(picked);
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Saved Up Next as “Saved queue” (5 songs)',
  );
  await dispatch('view.toggleQueue');
});

test('a playlist exports as M3U8 with paths relative to where it is saved', async () => {
  const p = (await playlists()).find((x) => x.name === 'Saved queue');
  if (!p) throw new Error('no playlist');
  const dir = join(base, 'Lists');
  mkdirSync(dir);
  // Saved through a link deeper than the real folder (a junction on Windows, no admin needed):
  // paths are relative to the folder's real path, as roots are stored.
  const linked = join(base, 'a', 'b', 'Linked');
  mkdirSync(dirname(linked), { recursive: true });
  symlinkSync(dir, linked, process.platform === 'win32' ? 'junction' : 'dir');
  const file = join(linked, 'saved.m3u8');
  await app.evaluate(({ dialog }, f) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: f });
  }, file);
  await go(`playlist/${String(p.id)}`);
  await ui
    .locator('[data-ui="playlist-view"]')
    .getByRole('button', { name: 'Playlist actions' })
    .click();
  await ui.getByRole('menuitem', { name: 'Export as M3U8…' }).click();
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Exported “Saved queue” as saved.m3u8 (5 songs)',
  );
  const lines = readFileSync(file, 'utf8').split('\n');
  expect(lines.slice(0, 2)).toEqual(['#EXTM3U', '#PLAYLIST:Saved queue']);
  expect(lines.at(-1)).toBe('');
  const paths = lines.filter((l) => l !== '' && !l.startsWith('#'));
  const infos = lines.filter((l) => l.startsWith('#EXTINF:'));
  expect(paths).toHaveLength(5);
  expect(infos).toHaveLength(5);
  for (const path of paths) {
    expect(path.startsWith('../Music/')).toBe(true);
    expect(path).not.toContain('\\');
    expect(existsSync(resolve(dir, path))).toBe(true);
  }
});
