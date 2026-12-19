import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { hostileDeepLinks } from '../fixtures/hostile';
import { appCommand, engineWindow, launch, uiWindow } from './launch';

const deepLink = 'nusic://import?url=https%3A%2F%2Fmusic.youtube.com%2Fwatch%3Fv%3Dabc';
const injected = ['--next', '--add', 'https://evil.example'];

async function expectOnlyImportSheet(args: string[]): Promise<void> {
  const app = await launch({ args });
  try {
    const ui = await uiWindow(app);
    // The link waits on its card: nothing is looked up until the user confirms (ADR-131).
    const card = ui.locator('[data-ui="import-card"]');
    await expect(card).toHaveAttribute('data-state', 'waiting');
    await expect(card).toContainText('https://music.youtube.com/watch?v=abc');
    const engine = await engineWindow(app);
    const state = await engine.evaluate(() => window.nusicEngineDebug.state());
    expect(state.paused).toBe(true);
  } finally {
    await app.close();
  }
}

// Desktop entries and protocol handlers put `--` before the URL (security.md threat 10).
test('a nusic:// URL after -- with extra flags dispatches only import.openSheet', async () => {
  await expectOnlyImportSheet(['--toggle', '--', deepLink, ...injected]);
});

test('a nusic:// URL followed by flags never runs those flags', async () => {
  const args = ['--toggle', deepLink, ...injected];
  if (process.platform === 'win32') {
    // Electron refuses to start when a switch follows a URL argument (CVE-2018-1000006): the
    // process exits before Nusic's code runs, so it never even opens its log.
    const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
    const cmd = appCommand(args);
    const run = spawnSync(cmd.exe, cmd.args, {
      env: { ...process.env, NUSIC_USER_DATA: userData },
      timeout: 30_000,
    });
    expect(run.error).toBeUndefined();
    expect(existsSync(join(userData, 'logs'))).toBe(false);
    return;
  }
  await expectOnlyImportSheet(args);
});

// Phase 5 exit criterion: a deep link with a hostile payload produces only the confirmation sheet.
// Each link arrives as the OS hands it to a running Nusic: a second launch with `-- <link>`.
test('hostile deep links open at most the import sheet, waiting, and contact nothing', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  const app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    await app.evaluate(({ dialog, net }) => {
      const seen = { requests: [] as string[], dialogs: 0 };
      (globalThis as { seen?: typeof seen }).seen = seen;
      net.request = (opts) => {
        seen.requests.push(typeof opts === 'string' ? opts : String(opts.url));
        throw new Error('no network in tests');
      };
      dialog.showMessageBox = () => {
        seen.dialogs++;
        return Promise.resolve({ response: 1, checkboxChecked: false });
      };
    });
    const cmd = appCommand([]);
    const env = { ...process.env, NUSIC_USER_DATA: userData };
    for (const link of hostileDeepLinks) {
      const child = spawn(cmd.exe, [...cmd.args, '--', link], { env, stdio: 'ignore' });
      expect(await new Promise((resolve) => child.once('exit', resolve))).toBe(0);
    }
    // Three links pass the checks (at most three in 10 s would anyway): an empty sheet, and two
    // links shown as text, waiting to be looked up.
    const cards = ui.locator('[data-ui="import-card"]');
    await expect(cards).toHaveCount(2);
    await expect(cards.nth(0)).toContainText('http://192.168.1.1/');
    await expect(cards.nth(1)).toContainText('https://example.com/<img/src=x/onerror=alert(1)>');
    for (const c of await cards.all()) await expect(c).toHaveAttribute('data-state', 'waiting');
    expect(await ui.locator('img[src="x"]').count()).toBe(0);
    expect((await engine.evaluate(() => window.nusicEngineDebug.state())).paused).toBe(true);
    const seen = await app.evaluate(
      () => (globalThis as { seen?: { requests: string[]; dialogs: number } }).seen,
    );
    expect(seen).toEqual({ requests: [], dialogs: 0 });
  } finally {
    await app.close();
  }
});

// Audit S2-1 (ADR-583): an AppImage's AppRun adds --no-sandbox wherever `unshare -Ur` fails, which
// would run every renderer and utility without Chromium's sandbox. Nusic refuses, saying why
// natively (printed here: test builds can't click a native box), before any window or library.
test('started with --no-sandbox, it says why and exits before any window', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  const cmd = appCommand(['--no-sandbox']);
  const env: Record<string, string | undefined> = {
    ...process.env,
    NUSIC_USER_DATA: userData,
    NUSIC_TEST_STARTUP_ANSWERS: '',
  };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.ELECTRON_RENDERER_URL;
  const child = spawn(cmd.exe, cmd.args, { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (b: Buffer) => {
    stderr += b.toString('utf8');
  });
  const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
  expect(code).toBe(1);
  expect(stderr).toContain('error box: ');
  expect(stderr).toContain(process.platform === 'linux' ? 'pacman package' : '--no-sandbox');
  expect(existsSync(join(userData, 'library.sqlite'))).toBe(false);
});
