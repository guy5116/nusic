import { expect, test } from '@playwright/test';
import { launch, uiWindow } from './launch';

test('the app launches into the shell', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await expect(ui.locator('[data-ui="app"]')).toBeVisible();
    await expect(ui.locator('[data-ui="titlebar"]')).toBeVisible();
  } finally {
    await app.close();
  }
});
