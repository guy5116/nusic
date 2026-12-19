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

test('with audio not kept ready, the paused engine sleeps; Play and the setting wake it (ADR-564)', async () => {
  const trackId =
    readdirSync(fixtureDir)
      .filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f))
      .sort()
      .indexOf('tone-440.wav') + 1;
  const app = await launch({ env: { NUSIC_FIXTURE_DIR: fixtureDir } });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    const run = (id: string, args: object = {}) =>
      ui.evaluate(
        ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'palette' }),
        [id, args] as const,
      );
    const keep = (on: boolean) =>
      ui.evaluate(
        (v) => window.nusic.settings.set({ id: 'playback.keepEngineAwake', value: v }),
        on,
      );
    const context = () => engine.evaluate(() => window.nusicEngineDebug.state().context);
    const level = () => engine.evaluate(() => window.nusicEngineDebug.level());

    await run('playback.playTrack', { trackId });
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(0.1);
    // The default keeps it running however long it is paused.
    await run('playback.pause');
    await engine.waitForTimeout(6_500);
    expect(await context()).toBe('running');

    await keep(false);
    await expect.poll(context, { timeout: 15_000 }).toBe('suspended');
    await run('playback.play');
    await expect.poll(context, { timeout: 10_000 }).toBe('running');
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(0.1);
    expect((await engine.evaluate(() => window.nusicEngineDebug.state())).paused).toBe(false);

    // Never during the sleep timer's fade, whose ramp runs on the context's clock; after it, yes.
    await run('playback.pause');
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('/engine/'),
      );
      w?.webContents.send('nusic:event', 'player.sleep', { fade: 8 });
    });
    await engine.waitForTimeout(6_500);
    expect(await context()).toBe('running');
    await expect.poll(context, { timeout: 15_000 }).toBe('suspended');
    await run('playback.play');
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(0.1);
    expect((await engine.evaluate(() => window.nusicEngineDebug.state())).sleepGain).toBe(1);

    await run('playback.pause');
    await expect.poll(context, { timeout: 15_000 }).toBe('suspended');
    await keep(true);
    await expect.poll(context, { timeout: 10_000 }).toBe('running');
  } finally {
    await app.close();
  }
});
