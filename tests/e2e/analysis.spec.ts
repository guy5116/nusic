// Loudness analysis and normalization (phase-4 §4.2): a library folder is analyzed in the
// background, Diagnostics shows the progress, and the engine plays each track at its gain.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { sine, wav } from '../../scripts/lib/wav';
import { provideFfmpeg } from '../fixtures/fake-tools/install';
import { engineWindow, launch, uiWindow } from './launch';

const RATE = 44_100;
const AMP = 0.1; // −20 dBFS: a 1 kHz tone this loud measures −20 LUFS and −20 dBTP

test('a folder is analyzed in the background and normalization sets the engine gain', async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  await provideFfmpeg(userData);
  const quiet = new Float32Array(RATE * 2);
  // A at −20 LUFS; B, half as loud, at −26 LUFS.
  for (const [name, amp] of [
    ['tone-a.wav', AMP],
    ['tone-b.wav', AMP / 2],
  ] as const) {
    const pcm = new Float32Array([...quiet, ...sine(1000, 30, RATE, 2, amp), ...quiet]);
    writeFileSync(join(music, name), wav(pcm, RATE, 2));
  }
  const app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, music);
    const set = async (id: string, value: unknown): Promise<void> => {
      const r = await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
        id,
        value,
      ] as const);
      expect(r.ok).toBe(true);
    };
    // Off first, so the first play is at unity gain.
    await set('playback.normalization', 'off');
    const added = await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'library.addFolder',
        args: { mode: 'watched' },
        origin: 'menu',
      }),
    );
    expect(added.ok).toBe(true);

    // Diagnostics shows the analysis finishing.
    await ui.evaluate(() => {
      location.hash = '#/diagnostics';
    });
    await expect(ui.getByTestId('diagnostics.analysisDone')).toHaveText('2', { timeout: 30_000 });
    await expect(ui.getByTestId('diagnostics.analysisPending')).toHaveText('0');
    await expect(ui.getByTestId('diagnostics.analysisState')).toHaveText('Done');

    const list = await ui.evaluate(() =>
      window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
    );
    if (!list.ok) throw new Error(list.error.code);
    const [a, b] = list.value.ids;
    const play = async (id = 0): Promise<void> => {
      const r = await ui.evaluate(
        (trackId) =>
          window.nusic.commands.dispatch({
            id: 'playback.playTrack',
            args: { trackId },
            origin: 'palette',
          }),
        id,
      );
      expect(r.ok).toBe(true);
    };
    await play(a);
    const level = (): Promise<number> => engine.evaluate(() => window.nusicEngineDebug.level());
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(AMP * 0.9);
    expect(await level()).toBeLessThan(AMP * 1.1);

    // Track gain: −14 − (−20) = +6 dB, within the peak's headroom. Applies to the playing track.
    await set('playback.normalization', 'track');
    await expect.poll(level, { timeout: 5_000 }).toBeGreaterThan(AMP * 1.8);
    expect(await level()).toBeLessThan(AMP * 2.2);
    // A lower target turns it down: −26 − (−20) = −6 dB.
    await set('playback.targetLufs', -26);
    await expect.poll(level, { timeout: 5_000 }).toBeLessThan(AMP * 0.55);
    expect(await level()).toBeGreaterThan(AMP * 0.45);
    // Loading B sets its own gain, 0 dB: it plays as loud as A does now, not 6 dB under.
    await play(b);
    await expect.poll(level, { timeout: 10_000 }).toBeLessThan(AMP * 0.1); // B's leading silence
    await expect.poll(level, { timeout: 10_000 }).toBeGreaterThan(AMP * 0.45);
    expect(await level()).toBeLessThan(AMP * 0.55);
  } finally {
    await app.close();
  }
});
