// Milestone 6.2 (phase-6-theming.md): the theme editor previews the whole app live, takes token
// values only through ThemeFileSchema, flags contrast as it changes, names the tokens that style a
// clicked element, undoes, and saves, exports, imports and deletes user themes under userData.
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { makeZip } from '../../src/main/tools/zip.fixture';
import { launch, uiWindow } from './launch';

const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-theme-editor-'));
const files = mkdtempSync(join(tmpdir(), 'nusic-e2e-theme-files-'));
const cover = join(import.meta.dirname, '../fixtures/generated/audio/cover.png');

let app: ElectronApplication;
let ui: Page;

const token = (name: string) =>
  ui.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const shown = () => ui.evaluate(() => document.documentElement.dataset.theme);
const run = (id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const editor = (): Locator => ui.locator('[data-ui="theme-editor"]');
const field = (name: string): Locator =>
  editor().locator(`[data-ui="theme-token"][data-token="${name}"]`).getByRole('textbox');
const savedTheme = () =>
  ui.evaluate(async () => {
    const r = await window.nusic.settings.getAll({});
    return r.ok ? r.value['appearance.theme'] : null;
  });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  app = await launch({ userData });
  ui = await uiWindow(app);
  await ui.evaluate(() => {
    Object.assign(window, { notReloaded: true });
  });
});

test.afterAll(async () => {
  await app.close();
});

test('the editor previews token edits live, and only values the theme schema takes', async () => {
  await ui.getByRole('button', { name: 'Nusic menu' }).click();
  await ui.getByRole('menuitem', { name: 'Theme editor…' }).click();
  await expect(editor()).toBeVisible();
  await expect(editor()).toContainText('A new theme, based on Nightshift');

  await field('--accent').fill('oklch(0.75 0.13 250)');
  await expect.poll(() => token('--accent')).toBe('oklch(0.75 0.13 250)');
  await expect(editor()).toHaveAttribute('data-state', 'changed');

  // Nothing outside the allowlist reaches the page: url(), declaration breaks, hex.
  for (const [name, value, message] of [
    ['--radius-1', 'url(https://evil.example/x.png)', 'plain values only'],
    ['--radius-1', '1px; background: red', 'plain values only'],
    ['--accent', 'red', 'a color is oklch()'],
    ['--accent', '#ff0000', 'plain values only'],
    ['--font-ui', 'x } body { display: none', 'plain values only'],
  ] as const) {
    await field(name).fill(value);
    await expect(editor().locator(`[data-token="${name}"]`)).toContainText(message);
  }
  expect(await token('--radius-1')).toBe('6px');
  expect(await token('--accent')).toBe('oklch(0.75 0.13 250)');
  expect(await token('--font-ui')).not.toContain('display');
  expect(await ui.evaluate(() => 'notReloaded' in window)).toBe(true);

  // The sliders write OKLCH.
  await editor().getByRole('button', { name: 'Adjust --accent', exact: true }).click();
  const hue = editor().getByRole('slider', { name: '--accent Hue', exact: true });
  await hue.focus();
  await ui.keyboard.press('ArrowRight');
  await expect.poll(() => token('--accent')).toBe('oklch(0.75 0.13 251)');
});

test('the contrast checker flags unreadable text as it is edited; undo and redo', async () => {
  const contrast = editor().locator('[data-ui="theme-contrast"]');
  await expect(contrast).toHaveAttribute('data-state', 'pass');
  await field('--text-1').fill('oklch(0.35 0.01 80)');
  await expect(contrast).toHaveAttribute('data-state', 'fail');
  await expect(contrast).toContainText('--text-1 on --surface-0');
  await expect(editor().locator('[data-token="--text-1"]')).toHaveAttribute(
    'data-state',
    'warning',
  );

  await editor().getByRole('button', { name: 'Undo theme edit' }).click();
  await expect(contrast).toHaveAttribute('data-state', 'pass');
  await expect.poll(() => token('--text-1')).toBe('oklch(0.8 0.01 80)');
  await run('theme.redo');
  await expect(contrast).toHaveAttribute('data-state', 'fail');
  await run('theme.undo');
  await expect(contrast).toHaveAttribute('data-state', 'pass');

  // The undo keys are the editor's while focus is in it (outside a text field).
  await editor().getByRole('button', { name: 'Undo theme edit' }).focus();
  await ui.keyboard.press('Control+Shift+Z');
  await expect(contrast).toHaveAttribute('data-state', 'fail');
  await ui.keyboard.press('Control+Z');
  await expect(contrast).toHaveAttribute('data-state', 'pass');
});

test('the inspector names the tokens that style what is clicked, without acting on it', async () => {
  const before = await ui.evaluate(() => window.location.hash);
  await editor().getByRole('button', { name: 'Inspect' }).click();
  await ui.locator('[data-ui="sidebar-item"]', { hasText: 'Albums' }).click();
  const inspected = editor().locator('[data-ui="theme-inspected"]');
  await expect(inspected).toContainText('sidebar-item is styled by:');
  for (const name of ['--radius-1', '--text-1', '--font-ui'])
    await expect(inspected.getByRole('button', { name, exact: true })).toBeVisible();
  // The click picked the link; it didn't follow it.
  expect(await ui.evaluate(() => window.location.hash)).toBe(before);
  await inspected.getByRole('button', { name: '--text-1', exact: true }).click();
  await expect(editor().getByRole('slider', { name: '--text-1 Lightness' })).toBeVisible();

  // From the keyboard: Enter on the focused element picks it, and doesn't press it.
  await editor().getByRole('button', { name: 'Inspect' }).click();
  await ui.getByRole('button', { name: 'Shuffle' }).focus();
  await ui.keyboard.press('Enter');
  await expect(inspected).toContainText('is styled by:');
  await expect(inspected).not.toContainText('sidebar-item');
  await expect(ui.getByRole('button', { name: 'Shuffle' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
});

test('the editor and Up Next share the right panel', async () => {
  await ui.getByRole('button', { name: 'Up next' }).click();
  await expect(editor()).toHaveCount(0);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'theme.edit', args: {}, origin: 'menu' }),
  );
  await expect(editor()).toBeVisible();
  await expect(ui.getByRole('button', { name: 'Up next' })).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  // The draft survived the round trip.
  await expect(editor()).toHaveAttribute('data-state', 'changed');
});

test('saving makes a user theme under userData that shows and survives a restart', async () => {
  await editor().getByRole('textbox', { name: 'Name' }).fill('Dusk');
  await editor().getByRole('button', { name: 'Save as new theme' }).click();
  await expect.poll(savedTheme).toBe('dusk');
  await expect.poll(shown).toBe('dusk');
  await expect(editor()).toContainText('Editing Dusk');
  await expect(editor()).toHaveAttribute('data-state', 'saved');
  // Nothing was dropped: the saved draft is the theme now edited.
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Saved the theme “Dusk”.');
  await expect(ui.locator('[data-ui="notices"]')).not.toContainText('dropped');
  const saved = JSON.parse(readFileSync(join(userData, 'themes/dusk/theme.json'), 'utf8')) as {
    name: string;
    extends: string;
    dark: { tokens: Record<string, string> };
  };
  expect(saved).toMatchObject({ name: 'Dusk', extends: 'nightshift' });
  expect(saved.dark.tokens['--accent']).toBe('oklch(0.75 0.13 251)');

  await editor().getByRole('button', { name: 'Close the theme editor' }).click();
  await expect(editor()).toHaveCount(0);
  expect(await token('--accent')).toBe('oklch(0.75 0.13 251)');
  await ui.getByRole('button', { name: 'Nusic menu' }).click();
  await ui.getByRole('menuitem', { name: 'Theme ›', exact: true }).click();
  await expect(ui.getByRole('menuitemradio', { name: 'Dusk' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await ui.keyboard.press('Escape');
  await ui.keyboard.press('Escape');

  await app.close();
  app = await launch({ userData });
  ui = await uiWindow(app);
  await expect.poll(shown).toBe('dusk');
  expect(await token('--accent')).toBe('oklch(0.75 0.13 251)');
});

test('a theme exports to a .nusictheme that imports back as a new theme', async () => {
  const out = join(files, 'dusk.nusictheme');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path });
  }, out);
  await run('theme.export');
  await expect.poll(() => existsSync(out)).toBe(true);

  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, out);
  await run('theme.import');
  await expect.poll(savedTheme).toBe('dusk-2');
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Imported the theme “Dusk”.');
  expect(await token('--accent')).toBe('oklch(0.75 0.13 251)');
});

test('a pack’s background image is served to the page as an image', async () => {
  const pack = join(files, 'paper-sky.nusictheme');
  writeFileSync(
    pack,
    makeZip([
      {
        name: 'theme.json',
        data: JSON.stringify({
          format: 1,
          name: 'Paper Sky',
          extends: 'paper',
          assets: { background: 'sky.png' },
        }),
      },
      { name: 'sky.png', data: readFileSync(cover) },
    ]),
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, pack);
  await run('theme.import');
  await expect.poll(savedTheme).toBe('paper-sky');
  await expect
    .poll(() => token('--theme-background'))
    .toBe('url("nusic-media://theme/paper-sky/background")');
  const loaded = await ui.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const img = new Image();
        img.onload = () => {
          resolve(img.naturalWidth);
        };
        img.onerror = () => {
          resolve(0);
        };
        img.src = 'nusic-media://theme/paper-sky/background';
      }),
  );
  expect(loaded).toBeGreaterThan(0);
});

test('a hostile pack is refused with a notice, and nothing is added', async () => {
  const pack = join(files, 'evil.nusictheme');
  writeFileSync(
    pack,
    makeZip([
      { name: 'theme.json', data: JSON.stringify({ format: 1, name: 'Evil' }) },
      { name: 'payload.js', data: 'alert(1)' },
    ]),
  );
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, pack);
  const r = await run('theme.import');
  expect(r.ok ? null : r.error.code).toBe('THEME_PACK_INVALID');
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'the pack holds a folder or a file themes can’t use',
  );
  expect(await savedTheme()).toBe('paper-sky');
  expect(existsSync(join(userData, 'themes/evil'))).toBe(false);
});

test('deleting a user theme asks natively first, trashes it, then shows the default theme', async () => {
  // The OS trash is stubbed: the test never touches the real one.
  await app.evaluate(({ dialog, shell }) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    shell.trashItem = (path) => {
      Object.assign(globalThis, { trashed: path });
      return Promise.resolve();
    };
  });
  await run('theme.delete');
  await expect.poll(savedTheme).toBe('nightshift');
  await expect.poll(shown).toBe('nightshift');
  const trashed = await app.evaluate(() => (globalThis as { trashed?: string }).trashed);
  expect(trashed && realpathSync(trashed)).toBe(realpathSync(join(userData, 'themes/paper-sky')));
  await ui.getByRole('button', { name: 'Nusic menu' }).click();
  await ui.getByRole('menuitem', { name: 'Theme ›', exact: true }).click();
  await expect(ui.getByRole('menuitemradio', { name: 'Paper Sky' })).toHaveCount(0);
  await ui.keyboard.press('Escape');
  await ui.keyboard.press('Escape');
  const r = await run('theme.delete', { id: 'paper' });
  expect(r.ok ? null : r.error.code).toBe('THEME_BUILTIN');
});
