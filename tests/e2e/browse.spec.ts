// Milestone 1.3 (phase-1-library-playback.md): the browse views over a scanned library. The
// hand-built track grid (ADR-010) exposes grid semantics and keyboard navigation; search,
// album, genre and folder views open from the keyboard; tracks drag to Up Next.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 400;

let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-browse-')), 'Music');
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
    .toBe(TRACKS);
});

test.afterAll(async () => {
  await app.close();
});

async function go(view: string): Promise<void> {
  await ui.evaluate((v) => {
    window.location.hash = `#/${v}`;
  }, view);
}

const rowIndex = (row: Locator): Promise<string | null> => row.getAttribute('aria-rowindex');
const focusedRow = (grid: Locator): Locator => grid.locator('[role="row"]:focus');
const selectedRows = (grid: Locator): Locator => grid.locator('[role="row"][aria-selected="true"]');

test('the Songs grid exposes grid semantics and moves, extends and sorts from the keyboard', async () => {
  await go('songs');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  const live = ui.locator('[data-ui="songs-view"] [aria-live="polite"]');
  await expect(grid).toHaveAttribute('aria-rowcount', String(TRACKS + 1));
  await expect(grid).toHaveAttribute('aria-multiselectable', 'true');
  // The default sort: artist ascending, named on the header and in the grid's description.
  await expect(grid.getByRole('columnheader', { name: 'Artist', exact: true })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await expect(grid.getByRole('columnheader', { name: 'Title', exact: true })).toHaveAttribute(
    'aria-sort',
    'none',
  );
  await expect(grid).toHaveAccessibleDescription('Sorted by Artist, ascending');
  // Column tracks are px (ADR-010).
  expect(await grid.evaluate((g) => g.style.getPropertyValue('--cols'))).toMatch(/^(\d+px ?)+$/);

  const rows = grid.getByRole('row');
  await expect(rows.nth(0)).toHaveAttribute('aria-rowindex', '1'); // the header row
  await rows.nth(1).click();
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', '2');
  await expect(focusedRow(grid)).toHaveAttribute('aria-selected', 'true');

  await ui.keyboard.press('ArrowDown');
  await ui.keyboard.press('ArrowDown');
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', '4');
  await expect(selectedRows(grid)).toHaveCount(1);

  await ui.keyboard.press('Shift+ArrowDown');
  await ui.keyboard.press('Shift+ArrowDown');
  await expect(selectedRows(grid)).toHaveCount(3);
  await expect(live).toHaveText('3 songs selected');
  await ui.keyboard.press('Shift+ArrowUp');
  await expect(selectedRows(grid)).toHaveCount(2);

  await ui.keyboard.press('End');
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', String(TRACKS + 1));
  await ui.keyboard.press('PageUp');
  // Key presses land asynchronously: wait for focus to move before reading where it went.
  await expect.poll(async () => Number(await rowIndex(focusedRow(grid)))).toBeLessThan(TRACKS + 1);
  expect(Number(await rowIndex(focusedRow(grid)))).toBeGreaterThan(TRACKS - 40);
  await ui.keyboard.press('Control+Home');
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', '2');
  await ui.keyboard.press('PageDown');
  await expect.poll(async () => Number(await rowIndex(focusedRow(grid)))).toBeGreaterThan(4);
  await ui.keyboard.press('Shift+Home');
  await expect.poll(() => selectedRows(grid).count()).toBeGreaterThan(3);

  await ui.keyboard.press('Control+a');
  await expect(live).toHaveText(`${String(TRACKS)} songs selected`);
  await ui.keyboard.press('Escape');
  await expect(selectedRows(grid)).toHaveCount(0);

  // Selection and focus are kept by track, so they survive a re-sort (the focused row stays
  // mounted wherever it moved).
  await rows.nth(3).click();
  const title = await selectedRows(grid).getByRole('rowheader').textContent();
  await grid.getByRole('button', { name: 'Title', exact: true }).click();
  await expect(grid.getByRole('columnheader', { name: 'Title', exact: true })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await expect(grid).toHaveAccessibleDescription('Sorted by Title, ascending');
  await expect(selectedRows(grid)).toHaveCount(1);
  await expect(selectedRows(grid).getByRole('rowheader')).toHaveText(title ?? '');
  await grid.getByRole('button', { name: 'Title', exact: true }).click();
  await expect(grid.getByRole('columnheader', { name: 'Title', exact: true })).toHaveAttribute(
    'aria-sort',
    'descending',
  );
  // The header updates at once; the setting is saved over IPC after it.
  await expect
    .poll(async () => {
      const settings = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return settings.ok ? settings.value['layout.trackColumns'] : null;
    })
    .toMatchObject({ sort: { by: 'title', desc: true } });
  // Type-ahead jumps by the sort column (titles sort without a leading article).
  await grid.locator('[role="row"][tabindex="0"]').focus();
  await ui.keyboard.type('mid');
  await expect(focusedRow(grid).getByRole('rowheader')).toHaveText(/^((the|a|an) )?mid/i);
  await expect(selectedRows(grid)).toHaveCount(1);

  await grid.getByRole('button', { name: 'Artist', exact: true }).click();
  await rows.nth(3).click();
  const artistTitle = await selectedRows(grid).getByRole('rowheader').textContent();

  // One tab stop: Shift+Tab leaves the grid from a row; Up from the first row reaches the
  // headers, Left/Right move between them, Down comes back to the focused row.
  await ui.keyboard.press('Shift+Tab');
  expect(await grid.evaluate((g) => g.contains(document.activeElement))).toBe(false);
  await ui.keyboard.press('Tab');
  await expect(focusedRow(grid).getByRole('rowheader')).toHaveText(artistTitle ?? '');
  await ui.keyboard.press('Control+Home');
  await ui.keyboard.press('ArrowUp');
  await expect(grid.getByRole('button', { name: 'Title', exact: true })).toBeFocused();
  await ui.keyboard.press('ArrowRight');
  await expect(grid.getByRole('button', { name: 'Artist', exact: true })).toBeFocused();
  await ui.keyboard.press('ArrowDown');
  await expect(focusedRow(grid)).toBeFocused();
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', '2');

  // A focusable separator resizes its column from the keyboard.
  const resizer = grid.getByRole('separator', { name: 'Resize Year' });
  const before = Number(await resizer.getAttribute('aria-valuenow'));
  await resizer.focus();
  await ui.keyboard.press('ArrowRight');
  await expect(resizer).toHaveAttribute('aria-valuenow', String(before + 16));
});

async function snapshot() {
  const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

test('rows come back after a library change that leaves the list as it was', async () => {
  await go('songs');
  const title = ui
    .getByRole('grid', { name: 'Songs' })
    .locator('[data-index="0"] [role="rowheader"]');
  await expect(title).not.toBeEmpty();
  // What main sends when, say, new cover thumbnails change albums but no track.
  await app.evaluate(({ webContents }) => {
    for (const w of webContents.getAllWebContents())
      w.send('nusic:event', 'library.changed', { kinds: ['albums'] });
  });
  await ui.waitForTimeout(300);
  await expect(title).not.toBeEmpty();
});

test('rows play, queue and open menus through commands', async () => {
  await go('recent');
  const grid = ui.getByRole('grid', { name: 'Recently added' });
  await grid.getByRole('row').nth(2).click();
  // Q queues the selection; with nothing loaded, the first queued track loads (paused).
  await ui.keyboard.press('q');
  await expect.poll(async () => (await snapshot()).current).not.toBeNull();
  // Shift+Q plays it next.
  await ui.keyboard.press('Shift+Q');
  await expect.poll(async () => (await snapshot()).manualTotal).toBe(1);

  await ui.keyboard.press('Shift+F10');
  const menu = ui.getByRole('menu', { name: 'Song actions' });
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Play',
    'Play next',
    'Add to queue',
    'Add to playlist',
    'Edit tags…',
    'Where it came from…',
    'Love',
    'Rating',
    'Go to album',
    'Go to artist',
    'Remove from library',
    'Delete file…',
  ]);
  await ui.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(focusedRow(grid)).toHaveAttribute('aria-rowindex', '3');

  // Enter plays the list as shown, from that row.
  await ui.keyboard.press('Enter');
  await expect
    .poll(async () => (await snapshot()).source)
    .toEqual({ kind: 'view', name: 'recent' });
  // The generated tracks are seconds long: pause so the queue stays put for the next test.
  for (const id of ['playback.pause', 'queue.clear'])
    await ui.evaluate(
      (c) => window.nusic.commands.dispatch({ id: c, args: {}, origin: 'menu' }),
      id,
    );
  await expect
    .poll(async () => (await snapshot()).manualTotal + (await snapshot()).upcomingTotal)
    .toBe(0);
});

test('search is instant, grouped and filterable', async () => {
  await go('songs');
  await ui.keyboard.press('Control+f');
  const field = ui.getByRole('searchbox', { name: 'Search' });
  await expect(field).toBeFocused();
  await field.fill('midnight');
  await expect(ui).toHaveURL(/#\/search$/);
  const view = ui.locator('[data-ui="search-view"]');
  await expect(view.getByRole('grid', { name: 'Songs' }).getByRole('row').nth(1)).toBeVisible();
  await expect(view.getByRole('heading', { name: 'Albums' })).toBeVisible();

  // Filters: the first result's artist narrows every row to that artist.
  const songs = view.getByRole('grid', { name: 'Songs' });
  const artist =
    ((await songs.getByRole('row').nth(1).getByRole('gridcell').first().textContent()) ?? '').split(
      ', ',
    )[0] ?? '';
  await field.fill(`artist:"${artist}" year:1000-3000`);
  // Rows re-render as the results arrive, so the check reads every Artist cell afresh each try.
  const artists = songs.locator('[data-index] [aria-colindex="2"]');
  await expect
    .poll(async () => {
      const texts = await artists.allTextContents();
      return texts.length > 0 && texts.every((x) => x.includes(artist));
    })
    .toBe(true);
  await field.fill('zzzzqx');
  await expect(view.getByRole('status')).toHaveText('Nothing in your library matches “zzzzqx”.');
  await field.fill('');
});

test('albums, genres and folders open from the keyboard', async () => {
  await ui.getByRole('link', { name: 'Albums' }).click();
  const albums = ui.getByRole('grid', { name: 'Albums' });
  await albums.getByRole('gridcell').first().focus();
  // Each key lands asynchronously: wait for focus to be in the grid, then to move, before Enter.
  await expect.poll(() => albums.evaluate((g) => g.contains(document.activeElement))).toBe(true);
  // The tile that has focus, or null when focus left the grid (then Enter would open nothing).
  const focused = (): Promise<string | null> =>
    albums.evaluate((g) =>
      g.contains(document.activeElement)
        ? (document.activeElement?.getAttribute('data-tile') ?? null)
        : null,
    );
  await expect.poll(focused).toBe('0');
  await ui.keyboard.press('ArrowRight');
  await expect.poll(focused).toBe('1');
  await ui.keyboard.press('Enter');
  await expect(ui).toHaveURL(/#\/album\/\d+$/);
  const page = ui.locator('[data-ui="album-view"]');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const tracks = page.getByRole('grid');
  await expect(tracks.getByRole('columnheader', { name: 'Album' })).toHaveCount(0);
  expect(Number(await tracks.getAttribute('aria-rowcount'))).toBeGreaterThan(1);

  await ui.getByRole('link', { name: 'Genres' }).click();
  const genres = ui.getByRole('grid', { name: 'Genres' });
  const genre = genres.getByRole('gridcell').first();
  const label = (await genre.getAttribute('aria-label')) ?? '';
  await genre.focus();
  await ui.keyboard.press('Enter');
  await expect(ui).toHaveURL(/#\/genre\/[A-Za-z0-9_-]+$/);
  await expect(ui.locator('[data-ui="genre-view"] h1')).toHaveText(label.split(',')[0] ?? '');

  await ui.getByRole('link', { name: 'Folders' }).click();
  const tree = ui.getByRole('tree', { name: 'Folders' });
  const root = tree.getByRole('treeitem', { name: /^Music/ });
  await expect(root).toHaveAttribute('aria-expanded', 'true');
  await expect(root).toHaveAttribute('aria-level', '1');
  await root.click();
  await ui.keyboard.press('ArrowDown');
  const child = tree.locator('[role="treeitem"][aria-selected="true"]');
  await expect(child).toHaveAttribute('aria-level', '2');
  const name = (await child.locator('span').nth(1).textContent()) ?? '';
  await expect(ui.getByRole('grid', { name })).toBeVisible();
  await ui.keyboard.press('ArrowLeft');
  await expect(root).toHaveAttribute('aria-selected', 'true');
  await ui.keyboard.press('ArrowLeft');
  await expect(root).toHaveAttribute('aria-expanded', 'false');
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

test('tracks dragged onto Up Next join the queue', async () => {
  // A loaded, paused track, so dropped tracks queue behind it and stay there.
  if ((await snapshot()).current === null) {
    const list = await ui.evaluate(() =>
      window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
    );
    await dispatch('queue.add', { trackIds: list.ok ? list.value.ids.slice(0, 1) : [] });
    await expect.poll(async () => (await snapshot()).current).not.toBeNull();
  }
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).not.toHaveAttribute('data-state', 'playing');
  await dispatch('queue.clear');

  await go('songs');
  await dispatch('view.toggleQueue');
  const panel = ui.locator('[data-ui="right-panel"]');
  await expect(panel).toBeVisible();
  const grid = ui.getByRole('grid', { name: 'Songs' });
  await grid.getByRole('row').nth(1).click();
  await grid
    .getByRole('row')
    .nth(3)
    .click({ modifiers: ['Shift'] });
  await expect(grid.locator('[role="row"][aria-selected="true"]')).toHaveCount(3);
  // A drag by hand. Chromium can report the drop target a few dragovers late on a loaded machine:
  // keep moving over the panel until it shows it is one, then drop.
  await grid.getByRole('row').nth(2).hover();
  await ui.mouse.down();
  const box = await panel.boundingBox();
  if (!box) throw new Error('no panel');
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2, { steps: 8 });
  let nudge = 0;
  await expect
    .poll(async () => {
      nudge = (nudge + 1) % 4;
      await ui.mouse.move(box.x + box.width / 2 + 6 + nudge, box.y + box.height / 2 + 6);
      return panel.getAttribute('data-drop-target');
    })
    .toBe('true');
  await ui.mouse.up();
  await expect(panel.getByRole('grid', { name: 'Next in queue' }).getByRole('row')).toHaveCount(3);
  await expect.poll(async () => (await snapshot()).manualTotal).toBe(3);
});

test('Up Next windows a long queue instead of capping it (ADR-063)', async () => {
  const list = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  await dispatch('queue.playContext', {
    source: { kind: 'view', name: 'songs' },
    trackIds: list.ok ? list.value.ids : [],
    index: 0,
  });
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).not.toHaveAttribute('data-state', 'playing');
  const total = (await snapshot()).upcomingTotal;
  expect(total).toBeGreaterThan(300); // well past the snapshot's 100 entries

  const panel = ui.locator('[data-ui="right-panel"]');
  if (!(await panel.isVisible())) await dispatch('view.toggleQueue');
  await expect(panel).toBeVisible();
  const upcoming = panel.getByRole('grid', { name: 'Next from Songs' });
  await expect(upcoming).toHaveAttribute('aria-rowcount', String(total));
  await upcoming.getByRole('row').first().click();
  await ui.keyboard.press('End');
  const last = upcoming.locator('[role="row"]:focus');
  await expect(last).toHaveAttribute('aria-rowindex', String(total));
  // The last block arrives from main and the row fills in.
  await expect(last).toHaveAttribute('data-key', /^c\d+$/);
  await expect(last).not.toContainText('Unknown track');
});
