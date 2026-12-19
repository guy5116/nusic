// Milestone 5.2 (phase-5-desktop-integration.md): the command palette, remappable keybindings
// with chords, conflict warnings and `when` contexts, and Vim mode (keybindings.md).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import i18next from 'i18next';
import { APP_NAME } from '../../src/shared/constants';
import { VIEWS } from '../../src/renderer/nav-views';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');

// The app's own words, as src/shared/i18n builds them (Playwright can't import its JSON module).
const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: JSON.parse(
        readFileSync(join(repo, 'src/shared/i18n/en.json'), 'utf8'),
      ) as object,
    },
  },
  initAsync: false,
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});
const t = (key: string, options: Record<string, unknown> = {}): string => i18n.t(key, options);
const TRACKS = 60;

let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-keys-')), 'Music');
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

const palette = (): Locator => ui.locator('[data-ui="palette"]');
const paletteInput = (): Locator => ui.locator('[data-ui="palette-input"]');
const activeOption = (): Locator => ui.locator('[data-ui="palette-option"][aria-selected="true"]');
const queuePanel = (): Locator => ui.locator('[data-ui="right-panel"]');
// The switch's input is visually hidden; its label takes the click.
const vimSwitch = (): Locator => ui.locator('label').filter({ hasText: 'Vim keys' });

/** Focus on the page itself, outside any field, list or control. */
async function focusPage(): Promise<void> {
  await ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

async function userBindings(): Promise<unknown> {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value['keys.bindings'] : null;
}

test('the palette finds and runs commands, settings and songs (Ctrl+K)', async () => {
  await go('songs');
  await focusPage();
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  // Typing "crossfade" jumps to that setting.
  await ui.keyboard.type('crossfade');
  await expect(activeOption()).toHaveAttribute('data-kind', 'setting');
  await expect(activeOption()).toContainText('Crossfade');
  await ui.keyboard.press('Enter');
  await expect(palette()).toHaveCount(0);
  await expect
    .poll(() => ui.evaluate(() => window.location.hash))
    .toBe('#/settings/playback/crossfadeSeconds');
  const row = ui.locator('[data-setting="playback.crossfadeSeconds"]');
  await expect(row).toHaveAttribute('data-state', 'target');
  await expect(row.locator('input')).toBeFocused();

  // A command, picked with the arrow keys and run with Enter.
  await focusPage();
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  await ui.keyboard.type('show hide up next');
  await expect(activeOption()).toContainText('Show / hide Up Next');
  await expect(activeOption()).toContainText('Ctrl+Shift+Q'); // its shortcut, from the keymap
  await ui.keyboard.press('ArrowDown');
  await ui.keyboard.press('ArrowUp');
  await ui.keyboard.press('Enter');
  await expect(queuePanel()).toBeVisible();
  await focusPage();
  await ui.keyboard.press('Control+Shift+q');
  await expect(queuePanel()).toHaveCount(0);

  // A song from the library search: it plays.
  const song = await ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const ids = list.ok ? list.value.ids : [];
    const rows = await window.nusic.library.rows({ ids });
    const pick = rows.ok
      ? rows.value.rows.find((r) => /^[A-Za-z][A-Za-z ]{5,}$/.test(r.title))
      : null;
    return pick ? { id: pick.id, title: pick.title } : null;
  });
  expect(song).not.toBeNull();
  if (!song) return;
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  await ui.keyboard.type(song.title);
  const option = ui
    .locator('[data-ui="palette-option"][data-kind="song"]')
    .filter({ hasText: song.title })
    .first();
  await option.click();
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
      return r.ok ? r.value.current : null;
    })
    .toBe(song.id);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'playback.pause', args: {}, origin: 'menu' }),
  );

  // Escape closes it; nothing runs.
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  await ui.keyboard.press('Escape');
  await expect(palette()).toHaveCount(0);
});

test('a remap warns about a conflict, and the new key wins once saved', async () => {
  await go('shortcuts');
  const row = ui.locator('[data-ui="shortcut"][data-command="view.toggleQueue"]');
  await row.getByRole('button', { name: 'Change the keys for Show / hide Up Next' }).click();
  const recorder = row.locator('[data-ui="shortcut-recorder"]');
  await expect(recorder).toBeFocused();
  await ui.keyboard.press('Control+k');
  await expect(recorder).toHaveText('Ctrl+K');
  await expect(row.locator('[data-ui="shortcut-conflict"]')).toContainText('Command palette');
  await row.getByRole('button', { name: 'Save anyway' }).click();
  await expect(row.locator('kbd')).toHaveText(['Ctrl+K']);
  await expect.poll(userBindings).toEqual([{ command: 'view.toggleQueue', key: 'ctrl+k' }]);
  // Both bindings stay listed as conflicting.
  await expect(row).toContainText('Also bound to Command palette');

  await focusPage();
  await ui.keyboard.press('Control+k');
  await expect(queuePanel()).toBeVisible();
  await expect(palette()).toHaveCount(0);
  await ui.keyboard.press('Control+k');
  await expect(queuePanel()).toHaveCount(0);

  // Reset gives Ctrl+K back to the palette.
  await row.getByRole('button', { name: 'Reset the keys for Show / hide Up Next' }).click();
  await expect.poll(userBindings).toEqual([]);
  await focusPage();
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  await ui.keyboard.press('Escape');
});

test('a chord runs on its second key, and not after the chord times out', async () => {
  await go('shortcuts');
  const row = ui.locator('[data-ui="shortcut"][data-command="view.toggleQueue"]');
  await row.getByRole('button', { name: 'Change the keys for Show / hide Up Next' }).click();
  const recorder = row.locator('[data-ui="shortcut-recorder"]');
  await expect(recorder).toBeFocused();
  await ui.keyboard.press('Control+g');
  await ui.keyboard.press('u');
  await expect(recorder).toHaveText('Ctrl+G U');
  await expect(row.locator('[data-ui="shortcut-conflict"]')).toHaveCount(0);
  await row.getByRole('button', { name: 'Save', exact: true }).click();
  await expect.poll(userBindings).toEqual([{ command: 'view.toggleQueue', key: 'ctrl+g u' }]);

  await focusPage();
  await ui.keyboard.press('Control+g');
  await ui.keyboard.press('u');
  await expect(queuePanel()).toBeVisible();
  await ui.keyboard.press('u'); // on its own, nothing
  await ui.keyboard.press('Control+g');
  await ui.keyboard.press('u');
  await expect(queuePanel()).toHaveCount(0);
  // keybindings.md §4: chords time out after 800 ms.
  await ui.keyboard.press('Control+g');
  await ui.waitForTimeout(1200);
  await ui.keyboard.press('u');
  await ui.waitForTimeout(300);
  await expect(queuePanel()).toHaveCount(0);

  await row.getByRole('button', { name: 'Reset the keys for Show / hide Up Next' }).click();
  await expect.poll(userBindings).toEqual([]);
});

test('`when` contexts: `/` searches outside a text field and is typed inside one', async () => {
  await go('albums');
  const search = ui.locator('[data-ui="search-field"] input');
  await search.click();
  await ui.keyboard.type('a/b');
  await expect(search).toHaveValue('a/b');
  // Space types too, instead of playing.
  await ui.keyboard.press('Space');
  await expect(search).toHaveValue('a/b ');
  await search.fill('');
  await go('albums');
  await focusPage();
  await ui.keyboard.press('/');
  await expect(search).toBeFocused();
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toBe('#/search');
  await expect(search).toHaveValue('');
});

test('the JSON editor saves what zod accepts and explains what it refuses', async () => {
  await go('shortcuts');
  await ui.getByRole('button', { name: 'Edit as JSON' }).click();
  const box = ui.locator('[data-ui="shortcuts-json"] textarea');
  await box.fill('[{"command":"player.toggleMute","key":"shift+/"}]');
  await ui.locator('[data-ui="shortcuts-json"]').getByRole('button', { name: 'Save' }).click();
  await expect(ui.locator('[data-ui="shortcuts-json"] [role="alert"]')).toContainText('0.key');
  await expect.poll(userBindings).toEqual([]);
  await box.fill('[{"command":"player.toggleMute","key":null}]');
  await ui.locator('[data-ui="shortcuts-json"]').getByRole('button', { name: 'Save' }).click();
  await expect(ui.locator('[data-ui="shortcuts-json"]')).toHaveCount(0);
  await expect.poll(userBindings).toEqual([{ command: 'player.toggleMute', key: null }]);
  const mute = ui.locator('[data-ui="shortcut"][data-command="player.toggleMute"]');
  await expect(mute).toContainText('No key');
  await ui.getByRole('button', { name: 'Reset all' }).click();
  await expect.poll(userBindings).toEqual([]);
  await expect(mute.locator('kbd')).toHaveText(['M']);
});

test('Vim keys move through a list: j, k, gg and G', async () => {
  await go('shortcuts');
  await vimSwitch().click();
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['keys.vim'] : null;
    })
    .toBe(true);
  await go('songs');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  const focused = grid.locator('[role="row"]:focus');
  await grid.getByRole('row').nth(1).click();
  await expect(focused).toHaveAttribute('aria-rowindex', '2');
  await ui.keyboard.press('j');
  await expect(focused).toHaveAttribute('aria-rowindex', '3');
  await ui.keyboard.press('j');
  await expect(focused).toHaveAttribute('aria-rowindex', '4');
  await ui.keyboard.press('k');
  await expect(focused).toHaveAttribute('aria-rowindex', '3');
  await expect(grid.locator('[role="row"][aria-selected="true"]')).toHaveCount(1);
  await ui.keyboard.press('Shift+G');
  await expect(focused).toHaveAttribute('aria-rowindex', String(TRACKS + 1));
  await ui.keyboard.press('g');
  await ui.keyboard.press('g');
  await expect(focused).toHaveAttribute('aria-rowindex', '2');

  // Off again: j is type-ahead, not a move.
  await go('shortcuts');
  await vimSwitch().click();
  await go('songs');
  await grid.getByRole('row').nth(1).click();
  await expect(focused).toHaveAttribute('aria-rowindex', '2');
  await ui.keyboard.press('Shift+G');
  await ui.waitForTimeout(300);
  await expect(focused).not.toHaveAttribute('aria-rowindex', String(TRACKS + 1));
});

test('global keys act outside text fields; a focused button keeps Space', async () => {
  await go('songs');
  const bar = ui.locator('[data-ui="now-playing"]');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  await grid.getByRole('row').nth(1).click();
  await ui.keyboard.press('Enter'); // plays the row
  await expect(bar).toHaveAttribute('data-state', 'playing');
  // In a list, Space still plays and pauses (ADR-322).
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'paused');
  // Right after a type-ahead letter, another key ends the typing: Space plays again.
  await ui.keyboard.press('z');
  await ui.keyboard.press('Escape');
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'paused');

  await focusPage();
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'paused');
  const mute = ui.getByRole('button', { name: 'Mute', exact: true });
  const shuffle = ui.getByRole('button', { name: 'Shuffle', exact: true });
  await ui.keyboard.press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await ui.keyboard.press('m');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await ui.keyboard.press('s');
  await expect(shuffle).toHaveAttribute('aria-pressed', 'true');
  await ui.keyboard.press('s');
  await expect(shuffle).toHaveAttribute('aria-pressed', 'false');
  const repeat = async (): Promise<string | null> => {
    const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
    return r.ok ? r.value.repeat : null;
  };
  await ui.keyboard.press('r');
  await expect.poll(repeat).toBe('all');
  await ui.keyboard.press('r');
  await expect.poll(repeat).toBe('one');
  await ui.keyboard.press('r');
  await expect.poll(repeat).toBe('off');

  // A focused button takes Space for itself: mute, not play.
  await mute.focus();
  await ui.keyboard.press('Space');
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await ui.keyboard.press('Space');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect(bar).toHaveAttribute('data-state', 'paused');

  // In a text field the same keys type.
  const search = ui.locator('[data-ui="search-field"] input');
  await search.click();
  await ui.keyboard.type('ms r');
  await expect(search).toHaveValue('ms r');
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect(shuffle).toHaveAttribute('aria-pressed', 'false');
  await expect(bar).toHaveAttribute('data-state', 'paused');
  await search.fill('');
});

test('Vim d d removes from Up Next, and / searches from a list', async () => {
  await go('shortcuts');
  await vimSwitch().click();
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['keys.vim'] : null;
    })
    .toBe(true);
  const manual = async (): Promise<number> => {
    const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
    return r.ok ? r.value.manualTotal : -1;
  };
  await go('songs');
  const grid = ui.getByRole('grid', { name: 'Songs' });
  // A loaded, paused track, so queued rows wait behind it instead of starting to play.
  await grid.getByRole('row').nth(3).click();
  await ui.keyboard.press('Enter');
  const bar = ui.locator('[data-ui="now-playing"]');
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'paused');
  await grid.getByRole('row').nth(1).click();
  const before = await manual();
  await ui.keyboard.press('q');
  await expect.poll(manual).toBe(before + 1);
  await ui.keyboard.press('j');
  await ui.keyboard.press('q');
  await expect.poll(manual).toBe(before + 2);

  await ui.keyboard.press('Control+Shift+q');
  const item = ui.locator('[data-ui="queue-item"][data-section="manual"]');
  await expect(item).toHaveCount(before + 2);
  await item.first().click();
  await expect(item.first()).toHaveAttribute('data-state', 'selected');
  await ui.keyboard.press('d');
  await ui.keyboard.press('d');
  await expect.poll(manual).toBe(before + 1);
  await ui.keyboard.press('Control+Shift+q');
  await expect(queuePanel()).toHaveCount(0);

  // `/` from a focused list, Vim on: the search field.
  await grid.getByRole('row').nth(1).click();
  await ui.keyboard.press('/');
  await expect(ui.locator('[data-ui="search-field"] input')).toBeFocused();

  await go('shortcuts');
  await vimSwitch().click();
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['keys.vim'] : null;
    })
    .toBe(false);
});

const CONTENT = '[data-ui="content"]';

/** How many elements in or matching `selector` Tab could stop on. */
const focusable = (selector: string): Promise<number> =>
  ui.evaluate(
    (sel) =>
      [...document.querySelectorAll<HTMLElement>(sel)]
        .flatMap((el) => [
          el,
          ...el.querySelectorAll<HTMLElement>(
            'a[href], button, input, select, textarea, [tabindex]',
          ),
        ])
        .filter((x) => x.tabIndex >= 0 && !x.matches(':disabled') && x.checkVisibility()).length,
    selector,
  );

/** The empty states that leave a view nothing to focus. */
const EMPTY_VIEWS = '[data-ui="rewind"][data-state="empty"], [data-ui="review-empty"]';

/** Tab until focus is inside `selector`; fails if focus falls to the page or sticks. */
async function tabInto(where: string, selector: string, max = 40): Promise<void> {
  const seen: string[] = [];
  for (let i = 0; i < max; i++) {
    await ui.keyboard.press('Tab');
    const at = await ui.evaluate((sel) => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      // Element identity across evaluations: a number per element, kept on the window.
      const w = window as unknown as { tabIds?: WeakMap<Element, number>; tabNext?: number };
      w.tabIds ??= new WeakMap();
      w.tabNext ??= 0;
      if (!w.tabIds.has(el)) w.tabIds.set(el, w.tabNext++);
      const label = el.getAttribute('aria-label') ?? el.textContent.slice(0, 30);
      return { id: `${String(w.tabIds.get(el))} ${el.tagName} ${label}`, in: !!el.closest(sel) };
    }, selector);
    expect(at, `${where}: focus fell to the page after ${String(i + 1)} Tabs`).not.toBeNull();
    if (!at) return;
    expect(at.id, `${where}: Tab stuck on ${at.id}`).not.toBe(seen.at(-1));
    // Round the whole window and back: done only when the view shows its empty state with nothing
    // to focus (Rewind with no plays disables its one button; an empty review queue has none).
    // Otherwise it may still be loading: go on, and fail if it never offers anything.
    if (
      seen.includes(at.id) &&
      (await focusable(selector)) === 0 &&
      (await ui.locator(EMPTY_VIEWS).count()) > 0
    )
      return;
    seen.push(at.id);
    if (at.in) return;
  }
  throw new Error(`${where}: Tab never reached ${selector} (${seen.join(' → ')})`);
}

/** Ctrl+K, a query, Enter on the entry it puts first. */
async function fromPalette(query: string, expected: string): Promise<void> {
  await ui.keyboard.press('Control+k');
  await expect(paletteInput()).toBeFocused();
  await ui.keyboard.type(query);
  await expect(activeOption()).toContainText(expected);
  await ui.keyboard.press('Enter');
  await expect(palette()).toHaveCount(0);
}

const hash = (): Promise<string> => ui.evaluate(() => window.location.hash);

// phase-5 exit criterion [local]: a keyboard-only walkthrough of every view, recorded as this
// script. Views open from the palette, pages inside them from their grids with Enter, and Tab
// walks each without getting stuck or losing focus until it reaches the view's content.
test('keyboard only: every view, Up Next and the import sheet', async () => {
  await go('songs');
  // A song played and paused from the grid, so Up Next has something in it.
  await tabInto('songs', `${CONTENT} [role="row"]`);
  await ui.keyboard.press('Enter');
  const bar = ui.locator('[data-ui="now-playing"]');
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await ui.keyboard.press('Space');
  await expect(bar).toHaveAttribute('data-state', 'paused');
  // Every view `nav.go` knows, so a new one joins the walk.
  expect(VIEWS.length).toBeGreaterThanOrEqual(24);
  for (const [path, key] of VIEWS) {
    const name = t(key);
    await fromPalette(`go to ${name}`, t('palette.goTo', { view: name }));
    await expect.poll(hash).toBe(`#/${path}`);
    await tabInto(path, CONTENT);
  }

  // An album, an artist and a genre: Tab to the grid, Enter opens the focused tile.
  const pages: [list: string, name: string, page: RegExp][] = [
    ['albums', 'Albums', /^#\/album\/\d+$/],
    ['artists', 'Artists', /^#\/artist\/\d+$/],
    ['genres', 'Genres', /^#\/genre\/.+$/],
  ];
  for (const [path, name, page] of pages) {
    await fromPalette(`go to ${name}`, `Go to ${name}`);
    await expect.poll(hash).toBe(`#/${path}`);
    await tabInto(path, `${CONTENT} [role="gridcell"]`);
    await ui.keyboard.press('Enter');
    await expect.poll(hash).toMatch(page);
    await tabInto(await hash(), CONTENT);
  }

  // A playlist, made from the palette.
  await fromPalette('new playlist', 'New playlist');
  await expect.poll(hash).toMatch(/^#\/playlist\/\d+$/);
  await tabInto('playlist', CONTENT);

  // Search: `/`, then a query.
  await ui.keyboard.press('/');
  await expect(ui.locator('[data-ui="search-field"] input')).toBeFocused();
  await ui.keyboard.type('the');
  await expect.poll(hash).toBe('#/search');
  await tabInto('search', CONTENT);

  // Up Next opens and closes from the keyboard, and Tab reaches it.
  await ui.keyboard.press('Control+Shift+q');
  await expect(queuePanel()).toBeVisible();
  await tabInto('Up Next', '[data-ui="right-panel"]');
  await ui.keyboard.press('Control+Shift+q');
  await expect(queuePanel()).toHaveCount(0);

  // The import sheet takes focus and Escape closes it.
  await ui.keyboard.press('Control+i');
  const sheet = ui.locator('[data-ui="import-sheet"]');
  await expect(sheet).toBeVisible();
  await expect
    .poll(() => ui.evaluate(() => !!document.activeElement?.closest('[data-ui="import-sheet"]')))
    .toBe(true);
  await ui.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
});
