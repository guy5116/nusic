import { expect, test, type ElectronApplication } from '@playwright/test';
import { engineWindow, launch, uiWindow, windowByUrl } from './launch';

let app: ElectronApplication;
test.beforeAll(async () => {
  app = await launch({ env: { NUSIC_E2E_TASKS: '1' } });
  await uiWindow(app);
  await engineWindow(app);
  await windowByUrl(app, '/tasks/');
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
  expect(all.map((w) => new URL(w.url).pathname.split('/')[1]).sort()).toEqual([
    'engine',
    'renderer',
    'tasks',
  ]);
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

test('no default menu: its hidden accelerators would bypass the keymap (ADR-448)', async () => {
  const menu = await app.evaluate(
    ({ Menu }) => Menu.getApplicationMenu()?.items.map((i) => i.role ?? i.label) ?? null,
  );
  if (process.platform === 'darwin') expect(menu).toEqual(['appmenu', 'editmenu']);
  else expect(menu).toBeNull();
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
  const tasksCsp = await csp(await windowByUrl(app, '/tasks/'));
  expect(tasksCsp).toContain('img-src nusic-media: data: blob:');
  expect(tasksCsp).not.toContain('media-src');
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
  const reset = await ui.evaluate(async () => {
    const r = await window.nusic.settings.reset({ id: 'playback.crossfadeSeconds' });
    const all = await window.nusic.settings.getAll({});
    return { ok: r.ok, value: all.ok ? all.value['playback.crossfadeSeconds'] : null };
  });
  expect(reset).toEqual({ ok: true, value: 0 });
  const badReset = await ui.evaluate(() => window.nusic.settings.reset({ id: 'no.such.setting' }));
  expect(badReset.ok).toBe(false);

  // Player channels (1.4): the engine alone may report, the UI alone reads summaries.
  expect(await ui.evaluate(() => Object.keys(window.nusic.player).sort())).toEqual([
    'snapshot',
    'upNext',
  ]);
  const wideWindow = await ui.evaluate(() =>
    window.nusic.player.upNext({ section: 'upcoming', offset: 0, limit: 501 }),
  );
  expect(wideWindow).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
  // Browse channels (1.3): bounded windows, well-formed folders and queries.
  const rejected = await ui.evaluate(async () => {
    const lib = window.nusic.library;
    const bad = [
      await lib.rows({ ids: Array.from({ length: 501 }, (_, i) => i + 1) }),
      await lib.list({ source: { kind: 'folder', rootId: 1, dir: '/etc/' } }),
      await lib.list({ source: { kind: 'folder', rootId: 1, dir: 'Music' } }),
      await lib.list({ source: { kind: 'all', sort: { by: 'path' as 'title', desc: false } } }),
      await lib.search({ query: 'x'.repeat(501) }),
      await lib.find({ ids: [1], by: 'title', text: '' }),
      await lib.find({ ids: [1], by: 'genre' as 'title', text: 'a' }),
      await lib.album({ id: -1 }),
    ];
    return bad.map((r) => (r.ok ? 'ok' : r.error.code));
  });
  expect(rejected).toEqual(Array.from({ length: 8 }, () => 'IPC_INVALID'));
  const tooMany = await ui.evaluate(() =>
    window.nusic.library.trackSummaries({ ids: Array.from({ length: 501 }, (_, i) => i + 1) }),
  );
  expect(tooMany).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });

  const engine = await engineWindow(app);
  const keys = await engine.evaluate(() => Object.keys(window.nusic).sort());
  expect(keys).toEqual(['on', 'output', 'player', 'settings']);
  expect(await engine.evaluate(() => Object.keys(window.nusic.output))).toEqual(['devices']);
  // The device list (4.3) is bounded.
  const forgedDevices = await engine.evaluate(() =>
    window.nusic.output.devices({
      devices: Array.from({ length: 65 }, () => ({ id: 'x', label: 'x', group: 'x' })),
    }),
  );
  expect(forgedDevices).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
  expect(await engine.evaluate(() => Object.keys(window.nusic.player).sort())).toEqual([
    'mediaAction',
    'report',
  ]);
  const forgedReport = await engine.evaluate(() =>
    window.nusic.player.report({ event: 'ended', seq: -1 } as never),
  );
  expect(forgedReport).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
  // OS media actions (ADR-007): only what MediaSession sends.
  const forgedAction = await engine.evaluate(() =>
    window.nusic.player.mediaAction({ action: 'seekto' } as never),
  );
  expect(forgedAction).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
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

test('the engine never sees microphones, and the media permission is denied (ADR-011)', async () => {
  const engine = await engineWindow(app);
  const result = await engine.evaluate(async () => {
    const devices = await navigator.mediaDevices.enumerateDevices();
    // Answered by the permission check handler, with or without a microphone attached.
    const mic = await navigator.permissions.query({ name: 'microphone' });
    let gum = 'resolved';
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => {
        t.stop();
      });
    } catch (e) {
      gum = (e as Error).name;
    }
    return {
      labeledInputs: devices.filter((d) => d.kind === 'audioinput' && d.label !== '').length,
      mic: mic.state,
      gum,
    };
  });
  expect(result.labeledInputs).toBe(0);
  expect(result.mic).toBe('denied');
  // NotFoundError on machines with no microphone (CI); either way it never resolves.
  expect(['NotAllowedError', 'NotFoundError']).toContain(result.gum);
});
