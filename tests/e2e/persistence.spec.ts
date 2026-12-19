import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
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

// ADR-582: saved sign-ins this launch can't decrypt are kept, said so, and set aside only when the
// user asks.
test('unreadable saved sign-ins are kept, shown in Diagnostics, and set aside on request', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-secrets-'));
  const junk = Buffer.from('not what safeStorage wrote, so it cannot be decrypted');
  writeFileSync(join(userData, 'secrets.bin'), junk);
  const app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    await ui.evaluate(() => {
      window.location.hash = '#/diagnostics';
    });
    const alert = ui.locator('[data-ui="secrets-unreadable"]');
    await expect(alert).toBeVisible();
    // Nothing that started with the app (Spotify, scrobbling, the remote) wrote over it.
    expect(readFileSync(join(userData, 'secrets.bin'))).toEqual(junk);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    });
    await alert.getByRole('button').click();
    await expect(alert).toHaveCount(0);
    const aside = readdirSync(userData).filter((f) => f.startsWith('secrets.bin.unreadable-'));
    expect(aside).toHaveLength(1);
    expect(readFileSync(join(userData, aside[0] ?? ''))).toEqual(junk);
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

// Audit S1-1: the dead engine stayed "ready" while its replacement loaded (did-start-navigation
// fires inside loadURL, before main listened), so a command sent then went to a page that hadn't
// loaded: dispatch said ok and the command was lost.
test('a command sent while a crashed engine is replaced runs once the new one loads', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    expect(await engine.evaluate(() => window.nusicEngineDebug.state().muted)).toBe(false);
    // As soon as the replacement window exists, before its page loads, the UI mutes.
    await app.evaluate(({ app: a, webContents }) => {
      a.once('browser-window-created', () => {
        const page = webContents.getAllWebContents().find((w) => w.getURL().includes('/renderer/'));
        void page?.executeJavaScript(
          `window.nusic.commands.dispatch({ id: 'player.toggleMute', args: {}, origin: 'palette' })
             .then((r) => { window.sentDuringRecovery = r; })`,
        );
      });
    });
    const replacement = app.waitForEvent('window');
    await killRenderer(app, '/engine/');
    const fresh = await replacement;
    await fresh.waitForLoadState('load');
    await expect
      .poll(() =>
        ui.evaluate(() => (window as { sentDuringRecovery?: unknown }).sentDuringRecovery),
      )
      .toEqual({ ok: true, value: {} });
    await expect.poll(() => fresh.evaluate(() => window.nusicEngineDebug.state().muted)).toBe(true);
  } finally {
    await app.close();
  }
});

// ADR-584: from the second crash in a row the next engine waits (1, 2, 4 s) and engine commands
// sent meanwhile wait with it; the fifth in a row makes none, and they fail visibly.
test('engine commands wait out a crash backoff, and fail once the engine is given up', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await engineWindow(app);
    const mute = (): Promise<unknown> =>
      ui.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'player.toggleMute', args: {}, origin: 'palette' }),
      );
    /** Kills the engine and waits until main has noticed: no engine window left. */
    const crash = async (): Promise<void> => {
      await killRenderer(app, '/engine/');
      await expect
        .poll(() =>
          app.evaluate(({ BrowserWindow }) =>
            BrowserWindow.getAllWindows().some((w) => w.webContents.getURL().includes('/engine/')),
          ),
        )
        .toBe(false);
    };
    const replaced = async (): Promise<Page> => {
      const next = await app.waitForEvent('window', { timeout: 10_000 });
      await next.waitForLoadState('load');
      return next;
    };

    let next = app.waitForEvent('window');
    await killRenderer(app, '/engine/'); // the first is replaced at once
    await (await next).waitForLoadState('load');

    next = replaced();
    await crash(); // the second: the next engine comes in 1 s
    expect(await mute()).toEqual({ ok: true, value: {} });
    const fresh = await next;
    await expect.poll(() => fresh.evaluate(() => window.nusicEngineDebug.state().muted)).toBe(true);

    for (let i = 3; i <= 4; i++) {
      next = replaced();
      await crash();
      await next;
    }
    await crash(); // the fifth: no engine follows
    expect(await mute()).toMatchObject({ ok: false, error: { code: 'ENGINE_UNAVAILABLE' } });
  } finally {
    await app.close();
  }
});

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
