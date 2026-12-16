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

test('UI commands still arrive after hash navigation (shell panel, import dialog)', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await expect(ui.locator('[data-ui="sidebar-item"][data-state="active"]')).toHaveAttribute(
      'href',
      '#/songs',
    );
    await ui.getByRole('link', { name: 'Albums' }).click();
    await ui.getByRole('button', { name: 'Up next' }).click();
    await expect(ui.locator('[data-ui="right-panel"]')).toBeVisible();
    await ui.getByRole('button', { name: 'Paste a link' }).click();
    await expect(ui.locator('[data-ui="import-sheet"]')).toBeVisible();
    await ui.keyboard.press('Escape');
    await expect(ui.locator('[data-ui="import-sheet"]')).toHaveCount(0);
    // Ctrl+I opens it from anywhere (keybindings.md).
    await ui.keyboard.press('Control+i');
    await expect(ui.locator('[data-ui="import-sheet"]')).toBeVisible();
  } finally {
    await app.close();
  }
});
