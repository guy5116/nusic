import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

test('settings in every scope survive a restart (library scope lives in the database)', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-persist-'));
  const first = await launch({ userData });
  const ui = await uiWindow(first);
  for (const [id, value] of [
    ['library.namingTemplate', '{artist}/{title}.{ext}'],
    ['device.volumeCap', 0.4],
    ['playback.crossfadeSeconds', 3],
    ['window.titlebar', 'none'],
  ] as const) {
    expect(
      (
        await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
          id,
          value,
        ] as const)
      ).ok,
    ).toBe(true);
  }
  await first.close();

  const second = await launch({ userData });
  const values = await (await uiWindow(second)).evaluate(() => window.nusic.settings.getAll({}));
  expect(values).toMatchObject({
    ok: true,
    value: {
      'library.namingTemplate': '{artist}/{title}.{ext}',
      'device.volumeCap': 0.4,
      'playback.crossfadeSeconds': 3,
      'window.titlebar': 'none',
    },
  });
  await second.close();
});

test('Diagnostics shows versions, the secrets backend and the database', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await ui.evaluate(() => {
      window.location.hash = '#/diagnostics';
    });
    await expect(ui.getByTestId('diagnostics.schema')).toHaveText(/^\d+$/);
    await expect(ui.getByTestId('diagnostics.journal')).toHaveText('wal');
    await expect(ui.getByTestId('diagnostics.secretsBackend')).not.toBeEmpty();
    await expect(ui.getByTestId('diagnostics.electron')).toHaveText(/^\d+\.\d+\.\d+/);
  } finally {
    await app.close();
  }
});

/** Kills a renderer's OS process, as an OOM kill would (forcefullyCrashRenderer is a no-op under the sandbox). */
async function killRenderer(app: ElectronApplication, part: string): Promise<void> {
  await app.evaluate(({ webContents }, p) => {
    const wc = webContents.getAllWebContents().find((w) => w.getURL().includes(p));
    if (wc) process.kill(wc.getOSProcessId(), 'SIGKILL');
  }, part);
}

test('a crashed engine is recreated and plays again; a crashed UI reloads', async () => {
  const app = await launch({ env: { NUSIC_FIXTURE_DIR: fixtureDir } });
  try {
    const ui = await uiWindow(app);
    await engineWindow(app);
    const replacement = app.waitForEvent('window');
    await killRenderer(app, '/engine/');
    const engine = await replacement;
    await engine.waitForURL(/\/engine\//);
    await engine.waitForLoadState('load');
    const r = await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'playback.playTrack',
        args: { trackId: 1 },
        origin: 'palette',
      }),
    );
    expect(r.ok).toBe(true);
    await expect
      .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().paused))
      .toBe(false);

    await killRenderer(app, '/renderer/');
    // Playwright's Page for a crashed target stays dead, so check the reloaded UI from main.
    await expect
      .poll(
        () =>
          app.evaluate(({ webContents }) => {
            const wc = webContents
              .getAllWebContents()
              .find((w) => w.getURL().includes('/renderer/'));
            return wc && !wc.isCrashed()
              ? (
                  wc.executeJavaScript(
                    'document.querySelector(\'[data-ui="app"]\') !== null',
                  ) as Promise<boolean>
                ).catch(() => false)
              : false;
          }),
        { timeout: 10_000 },
      )
      .toBe(true);
  } finally {
    await app.close();
  }
});
