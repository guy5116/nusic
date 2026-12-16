import { expect, test } from '@playwright/test';
import { launch, uiWindow } from './launch';

test('the app launches and renders the UI window', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await expect(ui.locator('[data-ui="app"]')).toBeAttached();
  } finally {
    await app.close();
  }
});
