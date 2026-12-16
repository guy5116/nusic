// Milestone 4.6 (phase-4 §4.6): a song's tags edited from its menu, previewed, confirmed for a
// watched folder in the native dialog, written by the tagger utility, shown again after the
// rescan, and undone with Ctrl+Z.
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const audio = join(import.meta.dirname, '../fixtures/generated/audio');

let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-tags-')), 'Music');
  mkdirSync(join(music, 'In'), { recursive: true });
  copyFileSync(join(audio, 'sine.flac'), join(music, 'In/one.flac'));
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
    .toBe(1);
});

test.afterAll(async () => {
  await app.close();
});

/** The song's title as the library has it. */
async function title(): Promise<string | undefined> {
  const list = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  const id = list.ok ? list.value.ids[0] : undefined;
  if (id === undefined) return undefined;
  const r = await ui.evaluate((i) => window.nusic.tags.load({ ids: [i], albums: false }), id);
  return r.ok ? r.value.tracks[0]?.values.title : undefined;
}

test('a tag edit is previewed, confirmed for a watched folder, shown, and undone', async () => {
  const before = await title();
  expect(before).toBeTruthy();
  await ui.evaluate(() => {
    window.location.hash = '#/songs';
  });
  const grid = ui.getByRole('grid', { name: 'Songs' });
  await grid.getByRole('row').nth(1).click({ button: 'right' });
  await ui
    .locator('[data-ui="context-menu"]')
    .getByRole('menuitem', { name: 'Edit tags…' })
    .click();

  const editor = ui.locator('[data-ui="tag-editor"]');
  await expect(editor).toBeVisible();
  await expect(editor.getByRole('textbox', { name: 'Title', exact: true })).toHaveValue(
    before ?? '',
  );
  await expect(editor.locator('[data-ui="tag-autotag"]')).toHaveAttribute('data-state', 'off');
  await editor.getByRole('textbox', { name: 'Title', exact: true }).fill('Edited Song');
  await editor.getByRole('button', { name: 'Preview 1 change' }).click();
  const preview = editor.locator('[data-ui="tag-preview"]');
  await expect(preview).toContainText('In/one.flac');
  await expect(preview).toContainText('Edited Song');
  await expect(editor.locator('[data-ui="tag-preview-summary"]')).toContainText('folder you watch');

  // The native confirmation names the file; Change files (0) says yes.
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { asked?: string };
    dialog.showMessageBox = (...args: unknown[]) => {
      const o = args.at(-1) as { detail?: string };
      g.asked = o.detail ?? '';
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
  });
  await editor.getByRole('button', { name: 'Apply' }).click();
  await expect(editor).toBeHidden();
  await expect.poll(title, { timeout: 20_000 }).toBe('Edited Song');
  expect(await app.evaluate(() => (globalThis as { asked?: string }).asked)).toContain(
    'In/one.flac',
  );
  await expect(grid).toContainText('Edited Song');
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Saved the tags of 1 file');

  await grid.getByRole('row').nth(1).click();
  await ui.keyboard.press('Control+z');
  await expect.poll(title, { timeout: 20_000 }).toBe(before);
  await expect(grid).toContainText(before ?? '');
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Put back the tags');
});
