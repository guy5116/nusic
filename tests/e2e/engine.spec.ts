import { readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

test('the engine plays a generated tone through Web Audio and the analyser sees signal', async () => {
  const files = readdirSync(fixtureDir)
    .filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f))
    .sort();
  const trackId = files.indexOf('tone-440.wav') + 1;
  expect(trackId).toBeGreaterThan(0);

  const app = await launch({ env: { NUSIC_FIXTURE_DIR: fixtureDir } });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    const r = await ui.evaluate(
      (id) =>
        window.nusic.commands.dispatch({
          id: 'playback.playTrack',
          args: { trackId: id },
          origin: 'palette',
        }),
      trackId,
    );
    expect(r.ok).toBe(true);
    await expect
      .poll(() => engine.evaluate(() => window.nusicEngineDebug.level()), { timeout: 10_000 })
      .toBeGreaterThan(0.1);
    const state = await engine.evaluate(() => window.nusicEngineDebug.state());
    expect(state.paused).toBe(false);
    expect(state.src).toBe(`nusic-media://track/${String(trackId)}`);
  } finally {
    await app.close();
  }
});
