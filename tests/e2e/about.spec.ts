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
    // The libraries added late (7.6): the updater, Milkdrop's renderer and Webamp. No preset pack
    // ships (ADR-556).
    for (const name of [
      'react',
      'electron',
      'zod',
      '@fontsource-variable/fraunces',
      'electron-updater',
      'butterchurn',
      'webamp',
    ]) {
      await expect(options.filter({ has: ui.getByText(name, { exact: true }) })).toHaveCount(1);
    }
    await expect(
      options.filter({ has: ui.getByText('butterchurn-presets', { exact: true }) }),
    ).toHaveCount(0);
    const text = ui.locator('[data-ui="license-text"]');
    await options.filter({ has: ui.getByText('zod', { exact: true }) }).click();
    await expect(text).toContainText('MIT License');
    await ui.keyboard.press('Escape');
    // Webamp's own copyright, and the packages inside its one file (ADR-557).
    await options.filter({ has: ui.getByText('webamp', { exact: true }) }).click();
    await expect(text).toContainText('Copyright (c) [2015] [Jordan Eldredge]');
    await expect(text).toContainText('--- jszip 3.10.1: (MIT OR GPL-3.0-or-later) ---');
    await ui.keyboard.press('Escape');
    await options.filter({ has: ui.getByText('butterchurn', { exact: true }) }).click();
    await expect(text).toContainText('--- ecma-proposal-math-extensions 0.0.2: MIT ---');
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
