import { expect, test } from '@playwright/test';
import { engineWindow, launch, uiWindow } from './launch';

const deepLink = 'nusic://import?url=https%3A%2F%2Fmusic.youtube.com%2Fwatch%3Fv%3Dabc';
const injected = ['--next', '--add', 'https://evil.example'];

async function expectOnlyImportSheet(args: string[]): Promise<void> {
  const app = await launch({ args });
  try {
    const ui = await uiWindow(app);
    await expect(ui.getByTestId('import-url')).toHaveText('https://music.youtube.com/watch?v=abc');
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
    // Electron refuses to start when a switch follows a URL argument (CVE-2018-1000006).
    await expect(launch({ args })).rejects.toThrow();
    return;
  }
  await expectOnlyImportSheet(args);
});
