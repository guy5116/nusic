import { expect, test } from '@playwright/test';
import { engineWindow, launch, uiWindow } from './launch';

test('a nusic:// URL in argv with extra flags dispatches only import.openSheet', async () => {
  const app = await launch({
    args: [
      '--toggle',
      'nusic://import?url=https%3A%2F%2Fmusic.youtube.com%2Fwatch%3Fv%3Dabc',
      '--next',
      '--add',
      'https://evil.example',
    ],
  });
  try {
    const ui = await uiWindow(app);
    await expect(ui.getByTestId('import-url')).toHaveText('https://music.youtube.com/watch?v=abc');
    const engine = await engineWindow(app);
    const state = await engine.evaluate(() => window.nusicEngineDebug.state());
    expect(state.paused).toBe(true);
  } finally {
    await app.close();
  }
});
