// Milestone 5.7, update auto-install (ADR-521–523): the update switches in Settings, and About's
// states for a pretend AppImage install (NUSIC_TEST_UPDATE, non-release builds only), whose GitHub
// and download are scripted in main: nothing leaves the machine.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import i18next from 'i18next';
import { APP_NAME } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: JSON.parse(
        readFileSync(join(import.meta.dirname, '../../src/shared/i18n/en.json'), 'utf8'),
      ) as object,
    },
  },
  initAsync: false,
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});
const t = (key: string, options: Record<string, unknown> = {}): string => i18n.t(key, options);

const setting = async (ui: Page, id: string): Promise<unknown> => {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value[id] : undefined;
};

test('updates: off by default; once on, About downloads, then installs only on Restart to update', async () => {
  const app = await launch({ env: { NUSIC_TEST_UPDATE: '1' } });
  try {
    const ui = await uiWindow(app);
    // The quit that follows the install is counted, not done.
    await app.evaluate(({ app: a }) => {
      const g = globalThis as { quits?: number; quit?: () => void };
      g.quits = 0;
      g.quit = a.quit.bind(a);
      a.quit = () => {
        g.quits = (g.quits ?? 0) + 1;
      };
    });

    await ui.evaluate(() => {
      window.location.hash = '#/settings/updates/installOnQuit';
    });
    for (const id of ['updates.check', 'updates.prerelease', 'updates.installOnQuit'])
      await expect(ui.locator(`[data-setting="${id}"] input[role="switch"]`)).not.toBeChecked();
    await ui.locator('[data-setting="updates.check"] label').click();
    await expect.poll(() => setting(ui, 'updates.check')).toBe(true);

    await ui.evaluate(() => {
      window.location.hash = '#/about';
    });
    const status = ui.locator('[data-ui="update-status"]');
    await expect(status).toHaveAttribute('data-state', 'current');
    await status.getByRole('button', { name: t('about.updates.check') }).click();
    await expect(status).toHaveAttribute('data-state', 'downloading');
    await expect(status.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '40');
    await expect(status).toHaveAttribute('data-state', 'ready');
    await expect(ui.locator('[data-ui="notices"]')).toContainText(
      t('notice.updates.ready', { version: '9.9.9' }),
    );
    // Downloaded is not installed.
    const installed = () =>
      app.evaluate(() => (globalThis as { updateInstalled?: boolean }).updateInstalled ?? false);
    expect(await installed()).toBe(false);
    await status.getByRole('button', { name: t('about.updates.restart') }).click();
    await expect.poll(installed).toBe(true);
    await expect.poll(() => app.evaluate(() => (globalThis as { quits?: number }).quits)).toBe(1);
  } finally {
    await app.evaluate(({ app: a }) => {
      const g = globalThis as { quit?: () => void };
      if (g.quit) a.quit = g.quit;
    });
    await app.close();
  }
});
