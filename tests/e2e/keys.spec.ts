// Milestone 5.2 (phase-5-desktop-integration.md): the command palette, remappable keybindings
// with chords, conflict warnings and `when` contexts, and Vim mode (keybindings.md).
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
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

// phase-5 exit criterion [local]: a keyboard-only walkthrough of every view. Each view opens from
// the palette; Tab then walks the page without getting stuck and reaches the view's content.
test('keyboard only: every view opens from the palette and Tab walks it', async () => {
  const views: [hash: string, name: string][] = [
    ['songs', 'Songs'],
    ['albums', 'Albums'],
    ['artists', 'Artists'],
    ['genres', 'Genres'],
    ['folder-tree', 'Folders'],
    ['recent', 'Recently added'],
    ['downloads', 'Downloads'],
    ['folders', 'Library folders'],
    ['tools', 'Download tools'],
    ['diagnostics', 'Diagnostics'],
    ['settings', 'Settings'],
    ['shortcuts', 'Keyboard shortcuts'],
    ['about', 'About Nusic'],
  ];
  for (const [hash, name] of views) {
    await focusPage();
    await ui.keyboard.press('Control+k');
    await expect(paletteInput()).toBeFocused();
    await ui.keyboard.type(`go to ${name}`);
    await expect(activeOption()).toContainText(`Go to ${name}`);
    await ui.keyboard.press('Enter');
    await expect.poll(() => ui.evaluate(() => window.location.hash)).toBe(`#/${hash}`);
    await expect(palette()).toHaveCount(0);

    const seen: string[] = [];
    let inContent = false;
    for (let i = 0; i < 30 && !inContent; i++) {
      await ui.keyboard.press('Tab');
      const at = await ui.evaluate(() => {
        const el = document.activeElement;
        if (!el || el === document.body) return null;
        // Element identity across evaluations: a number per element, kept on the window.
        const w = window as unknown as { tabIds?: WeakMap<Element, number>; tabNext?: number };
        w.tabIds ??= new WeakMap();
        w.tabNext ??= 0;
        if (!w.tabIds.has(el)) w.tabIds.set(el, w.tabNext++);
        const label = el.getAttribute('aria-label') ?? el.textContent.slice(0, 30);
        return {
          id: `${String(w.tabIds.get(el))} ${el.tagName} ${label}`,
          content: el.closest('[data-ui="content"]') !== null,
        };
      });
      expect(at, `${hash}: focus fell to the page after ${String(i + 1)} Tabs`).not.toBeNull();
      if (!at) break;
      expect(at.id, `${hash}: Tab stuck on ${at.id}`).not.toBe(seen.at(-1));
      seen.push(at.id);
      inContent = at.content;
    }
    expect(inContent, `${hash}: Tab never reached the view (${seen.join(' → ')})`).toBe(true);
  }
});
