import { expect, test, type ElectronApplication } from '@playwright/test';
import { engineWindow, launch, uiWindow } from './launch';

let app: ElectronApplication;
test.beforeAll(async () => {
  app = await launch();
  await uiWindow(app);
  await engineWindow(app);
});
test.afterAll(async () => {
  await app.close();
});

test('every window has the hardened webPreferences', async () => {
  const all = await app.evaluate(({ webContents }) =>
    webContents.getAllWebContents().map((wc) => ({
      url: wc.getURL(),
      // Present at runtime, missing from the typings.
      prefs: (
        wc as unknown as { getLastWebPreferences(): Record<string, unknown> }
      ).getLastWebPreferences(),
    })),
  );
  expect(all.length).toBeGreaterThanOrEqual(2);
  for (const { url, prefs } of all) {
    expect(prefs, url).toMatchObject({
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      nodeIntegrationInWorker: false,
      nodeIntegrationInSubFrames: false,
      webSecurity: true,
      allowRunningInsecureContent: false,
      experimentalFeatures: false,
      webviewTag: false,
    });
  }
});

test('each window gets its own CSP header', async () => {
  const ui = await uiWindow(app);
  const engine = await engineWindow(app);
  const csp = async (page: typeof ui): Promise<string | null> =>
    page.evaluate(async () => (await fetch(location.href)).headers.get('content-security-policy'));
  const uiCsp = await csp(ui);
  const engineCsp = await csp(engine);
  expect(uiCsp).toContain("media-src 'none'");
  expect(uiCsp).toContain("connect-src 'self';");
  expect(uiCsp).not.toContain('nonce');
  expect(engineCsp).toContain("connect-src 'self' nusic-media:");
  expect(engineCsp).toContain('media-src nusic-media: blob:');
  expect(uiCsp).not.toEqual(engineCsp);
});

test('CSP blocks inline scripts and keeps the UI away from nusic-media', async () => {
  const ui = await uiWindow(app);
  const ran = await ui.evaluate(() => {
    const s = document.createElement('script');
    s.textContent = 'window.__inlineRan = true';
    document.body.append(s);
    return (window as unknown as { __inlineRan?: boolean }).__inlineRan === true;
  });
  expect(ran).toBe(false);
  const fetched = await ui.evaluate(async () => {
    try {
      await fetch('nusic-media://track/1');
      return true;
    } catch {
      return false;
    }
  });
  expect(fetched).toBe(false);
});

test('navigation away from the app and new windows are blocked', async () => {
  const ui = await uiWindow(app);
  const before = app.windows().length;
  const opened = await ui.evaluate(() => window.open('file:///etc/passwd') === null);
  expect(opened).toBe(true);
  await ui.evaluate(() => {
    window.location.href = 'file:///etc/passwd';
  });
  await ui.waitForTimeout(500);
  expect(ui.url()).toMatch(/^nusic-app:\/\/nusic\/renderer\//);
  expect(app.windows().length).toBe(before);
});

test('IPC rejects malformed payloads and channels outside the window allowlist', async () => {
  const ui = await uiWindow(app);
  const bad = await ui.evaluate(() => window.nusic.settings.set({ id: 42 } as never));
  expect(bad).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
  const good = await ui.evaluate(() =>
    window.nusic.settings.set({ id: 'playback.crossfadeSeconds', value: 2 }),
  );
  expect(good.ok).toBe(true);
  const invalidValue = await ui.evaluate(() =>
    window.nusic.settings.set({ id: 'playback.crossfadeSeconds', value: 99 }),
  );
  expect(invalidValue).toMatchObject({ ok: false, error: { code: 'SETTING_INVALID' } });

  // Player channels (1.4): the engine alone may report, the UI alone reads summaries.
  expect(await ui.evaluate(() => Object.keys(window.nusic.player).sort())).toEqual(['snapshot']);
  const tooMany = await ui.evaluate(() =>
    window.nusic.library.trackSummaries({ ids: Array.from({ length: 501 }, (_, i) => i + 1) }),
  );
  expect(tooMany).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });

  const engine = await engineWindow(app);
  const keys = await engine.evaluate(() => Object.keys(window.nusic).sort());
  expect(keys).toEqual(['on', 'player', 'settings']);
  expect(await engine.evaluate(() => Object.keys(window.nusic.player))).toEqual(['report']);
  const forgedReport = await engine.evaluate(() =>
    window.nusic.player.report({ event: 'ended', seq: -1 } as never),
  );
  expect(forgedReport).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
  const forged = await engine.evaluate(
    () => (window as unknown as { ipcRenderer?: unknown }).ipcRenderer === undefined,
  );
  expect(forged).toBe(true);
});

test('a packaged build ignores the dev origin', async () => {
  test.skip(process.env.NUSIC_E2E_TARGET !== 'packaged', 'packaged e2e flavor only');
  const packaged = await launch({ env: { ELECTRON_RENDERER_URL: 'http://localhost:5173' } });
  try {
    const ui = await uiWindow(packaged);
    expect(ui.url()).toMatch(/^nusic-app:\/\/nusic\//);
    await ui.evaluate(() => {
      window.location.href = 'http://localhost:5173/renderer/index.html';
    });
    await ui.waitForTimeout(500);
    expect(ui.url()).toMatch(/^nusic-app:\/\/nusic\//);
  } finally {
    await packaged.close();
  }
});
