// Milestone 5.1 (phase-5-desktop-integration.md): the mini player window (a sandboxed renderer
// with the UI's CSP, its own preload, port and command allowlist), close to tray and start
// minimized with a tray host present or simulated absent, launch at login on Linux, and a second
// launch raising a hidden window. The tray itself and the taskbar need a real desktop ([manual]).
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { id3v24 } from '../../scripts/lib/id3';
import { APP_SLUG, MINI_WINDOW_TITLE } from '../../src/shared/constants';
import { appCommand, engineWindow, fixtureDir, launch, uiWindow, windowByUrl } from './launch';

test.describe.configure({ mode: 'serial' });

const uiState = (app: ElectronApplication) =>
  app.evaluate(({ BrowserWindow }) => {
    const ui = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/renderer/'),
    );
    return ui ? { visible: ui.isVisible(), destroyed: ui.isDestroyed() } : null;
  });
const dispatch = (page: Page, id: string, args: object = {}) =>
  page.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const setSetting = (page: Page, id: string, value: unknown) =>
  page.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [id, value] as const);

test.describe('the mini player and close to tray, with a tray host', () => {
  const config = mkdtempSync(join(tmpdir(), 'nusic-e2e-xdg-'));
  let app: ElectronApplication;
  let ui: Page;

  test.beforeAll(async () => {
    const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-mini-lib-')), 'Strip');
    mkdirSync(root, { recursive: true });
    // The 180 s CBR fixture under a tag of its own (its own tag stripped).
    const b = readFileSync(join(fixtureDir, 'seek-cbr.mp3'));
    const start =
      b.subarray(0, 3).toString('latin1') === 'ID3'
        ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
        : 0;
    const tags = id3v24({ title: 'Small Hours', artist: 'Ann', album: 'Strip', track: '1' });
    writeFileSync(join(root, '01.mp3'), Buffer.concat([tags, b.subarray(start)]));
    app = await launch({ env: { NUSIC_TEST_TRAY_HOST: '1', XDG_CONFIG_HOME: config } });
    ui = await uiWindow(app);
    await engineWindow(app);
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, root);
    await dispatch(ui, 'library.addFolder', { mode: 'watched' });
    await expect
      .poll(
        async () => {
          const r = await ui.evaluate(() => window.nusic.library.trackSummaries({ ids: [1] }));
          return r.ok ? r.value.tracks.length : 0;
        },
        { timeout: 30_000 },
      )
      .toBe(1);
  });
  test.afterAll(async () => {
    await app.close();
  });

  test('the mini player is a locked-down window titled exactly for compositor rules', async () => {
    await dispatch(ui, 'mini.toggle');
    const mini = await windowByUrl(app, '/mini/');
    await expect(mini.locator('[data-ui="mini"]')).toHaveAttribute('data-state', 'idle');
    const facts = await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('/mini/'),
      );
      if (!w) throw new Error('no mini window');
      return {
        title: w.getTitle(),
        prefs: (
          w.webContents as unknown as { getLastWebPreferences(): Record<string, unknown> }
        ).getLastWebPreferences(),
      };
    });
    expect(facts.title).toBe(MINI_WINDOW_TITLE);
    // The page can't rename it either.
    await mini.evaluate(() => {
      document.title = 'Something else';
    });
    const renamed = await app.evaluate(
      ({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .find((x) => x.webContents.getURL().includes('/mini/'))
          ?.getTitle() ?? '',
    );
    expect(renamed).toBe(MINI_WINDOW_TITLE);
    expect(facts.prefs).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
    }); // getLastWebPreferences() doesn't report spellcheck; both windows share hardenedPreferences

    // The UI's CSP, and no audio, Node or nusic-media fetches.
    const csp = await mini.evaluate(async () =>
      (await fetch(location.href)).headers.get('content-security-policy'),
    );
    const uiCsp = await ui.evaluate(async () =>
      (await fetch(location.href)).headers.get('content-security-policy'),
    );
    expect(csp).toBe(uiCsp);
    expect(csp).toContain("media-src 'none'");
    expect(await mini.evaluate(() => typeof (window as { require?: unknown }).require)).toBe(
      'undefined',
    );

    // Only the channels a mini window may use, and only transport and window commands.
    expect(await mini.evaluate(() => Object.keys(window.nusic).sort())).toEqual([
      'app',
      'commands',
      'covers',
      'customCss',
      'desktopPalette',
      'library',
      'on',
      'player',
      'settings',
      'themes',
    ]);
    expect(await mini.evaluate(() => Object.keys(window.nusic.settings))).toEqual(['getAll']);
    expect(await mini.evaluate(() => Object.keys(window.nusic.themes))).toEqual(['list']);
    // Dynamic color (6.3): a cover's palette and the synced desktop palette, read-only.
    expect(await mini.evaluate(() => Object.keys(window.nusic.covers))).toEqual(['palette']);
    expect(await mini.evaluate(() => Object.keys(window.nusic.desktopPalette))).toEqual(['get']);
    // The user's stylesheet (6.4), read-only: the mini player is styled like the main window.
    expect(await mini.evaluate(() => Object.keys(window.nusic.customCss))).toEqual(['get']);
    const forbidden = await mini.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'library.addFolder',
        args: { mode: 'watched' },
        origin: 'palette',
      }),
    );
    expect(forbidden).toMatchObject({ ok: false, error: { code: 'CMD_FORBIDDEN' } });

    // Navigation away stays blocked.
    await mini.evaluate(() => {
      window.location.href = 'file:///etc/passwd';
    });
    await mini.waitForTimeout(300);
    expect(mini.url()).toMatch(/^nusic-app:\/\/nusic\/mini\//);
  });

  test('the mini player follows playback over its own engine port and switches layouts', async () => {
    const mini = await windowByUrl(app, '/mini/');
    const root = mini.locator('[data-ui="mini"]');
    await dispatch(ui, 'playback.playTrack', { trackId: 1 });
    await expect(root).toHaveAttribute('data-state', 'playing');
    await expect(mini.locator('[data-ui="mini-title"]')).toHaveText('Small Hours');
    await expect(mini.locator('[data-ui="mini-artist"]')).toHaveText('Ann');
    const progress = mini.locator('[data-ui="mini-progress"]');
    await expect
      .poll(async () => Number(await progress.getAttribute('aria-valuenow')), { timeout: 10_000 })
      .toBeGreaterThan(0);

    // The mini's own pause button runs as the `mini` origin.
    await mini.locator('[data-ui="mini-toggle"]').click();
    await expect(root).toHaveAttribute('data-state', 'paused');
    await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');

    for (const layout of ['text', 'art', 'strip'] as const) {
      await dispatch(ui, 'mini.setLayout', { layout });
      await expect(root).toHaveAttribute('data-layout', layout);
      await expect(mini.locator('[data-ui="mini-art"]')).toHaveCount(layout === 'text' ? 0 : 1);
    }

    // A recreated engine gets a port to the open mini player too.
    const replacement = app.waitForEvent('window');
    await app.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/engine/'));
      if (wc) process.kill(wc.getOSProcessId(), 'SIGKILL');
    });
    await (await replacement).waitForLoadState('load');
    await expect
      .poll(async () => (await dispatch(ui, 'playback.playTrack', { trackId: 1 })).ok)
      .toBe(true);
    await expect(root).toHaveAttribute('data-state', 'playing', { timeout: 10_000 });

    // The mini closes itself: its page can be gone before the click returns.
    await mini
      .getByRole('button', { name: 'Close the mini player' })
      .click()
      .catch((e: unknown) => {
        if (!mini.isClosed()) throw e;
      });
    await expect.poll(() => app.windows().some((w) => w.url().includes('/mini/'))).toBe(false);
  });

  test('closing the window hides it to the tray, and showing brings it back', async () => {
    await setSetting(ui, 'window.closeToTray', true);
    await dispatch(ui, 'window.close');
    await expect.poll(() => uiState(app)).toEqual({ visible: false, destroyed: false });
    // Playback and commands still work with the window hidden.
    expect((await dispatch(ui, 'player.volume', { to: 0.5 })).ok).toBe(true);

    // A second launch raises it (single-instance forwarding).
    const userData = await app.evaluate(({ app: a }) => a.getPath('userData'));
    const cmd = appCommand([]);
    const second = spawn(cmd.exe, cmd.args, {
      env: { ...process.env, NUSIC_USER_DATA: userData },
      stdio: 'ignore',
    });
    // Listened for at once: the second instance quits as soon as it has handed over, which can
    // be before the window shows.
    const exited = new Promise((r) => second.once('exit', r));
    await expect
      .poll(() => uiState(app), { timeout: 20_000 })
      .toEqual({
        visible: true,
        destroyed: false,
      });
    await exited;
    await setSetting(ui, 'window.closeToTray', false);
  });

  test('launch at login writes and removes its own autostart entry (Linux)', async () => {
    test.skip(process.platform !== 'linux', 'XDG autostart is Linux; Windows uses login items');
    const file = join(config, 'autostart', `${APP_SLUG}.desktop`);
    await setSetting(ui, 'window.launchAtLogin', true);
    await expect.poll(() => existsSync(file)).toBe(true);
    const entry = readFileSync(file, 'utf8');
    expect(entry).toContain('[Desktop Entry]');
    expect(entry).toMatch(/^Exec="[^"]+"/m);
    expect(entry).toContain('X-Nusic-Managed=true');
    await setSetting(ui, 'window.launchAtLogin', false);
    await expect.poll(() => existsSync(file)).toBe(false);
  });
});

test('without a tray host, close to tray is off and explained, and closing quits', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-notray-'));
  const app = await launch({ userData, env: { NUSIC_TEST_TRAY_HOST: '0' } });
  const ui = await uiWindow(app);
  await setSetting(ui, 'window.closeToTray', true);
  await expect(ui.locator('[data-ui="notices"]')).toContainText('No system tray was found');
  const exited = new Promise<void>((resolve) =>
    app.process().once('exit', () => {
      resolve();
    }),
  );
  await dispatch(ui, 'window.close').catch(() => undefined);
  await exited;

  // The next launch explains it again.
  const again = await launch({ userData, env: { NUSIC_TEST_TRAY_HOST: '0' } });
  try {
    const ui2 = await uiWindow(again);
    await expect(ui2.locator('[data-ui="notices"]')).toContainText('No system tray was found');
  } finally {
    await again.close();
  }
});

test('start minimized with a tray starts hidden, and showing it brings it back', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-startmin-'));
  const first = await launch({ userData, env: { NUSIC_TEST_TRAY_HOST: '1' } });
  await setSetting(await uiWindow(first), 'window.startMinimized', true);
  await first.close();
  const app = await launch({ userData, env: { NUSIC_TEST_TRAY_HOST: '1' } });
  try {
    const ui = await uiWindow(app);
    await ui.waitForLoadState('load');
    await expect.poll(() => uiState(app)).toEqual({ visible: false, destroyed: false });
    await dispatch(ui, 'window.show');
    await expect.poll(() => uiState(app)).toEqual({ visible: true, destroyed: false });
  } finally {
    await app.close();
  }
});
