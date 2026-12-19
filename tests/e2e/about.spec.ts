import { expect, test } from '@playwright/test';
import { REPO_URL } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

test('About lists third-party notices and opens the repository externally', async () => {
  const app = await launch();
  try {
    await app.evaluate(({ shell }) => {
      const opened: string[] = [];
      (globalThis as { opened?: string[] }).opened = opened;
      shell.openExternal = (url: string) => {
        opened.push(url);
        return Promise.resolve();
      };
    });
    const ui = await uiWindow(app);
    await ui.evaluate(() => {
      window.location.hash = '#/about';
    });
    const options = ui.getByRole('listbox').getByRole('option');
    // The libraries added late (7.6): the updater, and Milkdrop's renderer and presets.
    for (const name of [
      'react',
      'electron',
      'zod',
      '@fontsource-variable/fraunces',
      'electron-updater',
      'butterchurn',
      'butterchurn-presets',
      'webamp',
    ]) {
      await expect(options.filter({ has: ui.getByText(name, { exact: true }) })).toHaveCount(1);
    }
    await options.filter({ has: ui.getByText('zod', { exact: true }) }).click();
    await expect(ui.locator('[data-ui="license-text"]')).toContainText('MIT License');
    await ui.keyboard.press('Escape');

    await ui.getByRole('link', { name: 'Source code' }).click();
    await expect
      .poll(() => app.evaluate(() => (globalThis as { opened?: string[] }).opened))
      .toEqual([REPO_URL]);
    expect(ui.url()).toContain('#/about');
  } finally {
    await app.close();
  }
});
