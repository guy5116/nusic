// Milestone 7.3 (phase-7 §7.3): the waveform seek bar. A song shows the plain bar until the
// analyzer's peaks arrive, then its waveform, played and unplayed apart, with a gap where each of
// its chapters starts and the chapter's title beside the time under the pointer. The slider over
// it seeks from the keyboard and reads to screen readers as before. Stage view shows it too;
// reduced motion stops its grow-in, and `layout.waveform` turns it off.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { provideFfmpeg } from '../fixtures/fake-tools/install';
import { WAVE_CHAPTERS, WAVE_TITLE, waveformSong } from '../fixtures/waveform';
import { engineWindow, launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;
let song: number;

test.describe.configure({ mode: 'serial' });

/** Analysis waits while on battery (ADR-233): so the song's peaks arrive only when the test says. */
const battery = (on: boolean): Promise<void> =>
  app.evaluate(({ powerMonitor }, b) => {
    powerMonitor.isOnBatteryPower = () => b;
    if (!b) powerMonitor.emit('on-ac');
  }, on);

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

const bar = () => ui.locator('[data-ui="now-playing"]');
const seek = () => bar().locator('[data-ui="now-playing-seek"]');
const slider = () => bar().getByRole('slider', { name: 'Position' });

test.beforeAll(async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-wave-'));
  await provideFfmpeg(userData);
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-wave-lib-'));
  waveformSong(music);
  app = await launch({ userData });
  ui = await uiWindow(app);
  await battery(true);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await dispatch('library.addFolder', { mode: 'watched' });
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok && r.value.tracks === 1 && r.value.roots.every((x) => x.scan === null);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const r = await ui.evaluate((q) => window.nusic.library.search({ query: q }), WAVE_TITLE);
  const id = r.ok ? r.value.tracks[0] : undefined;
  if (id === undefined) throw new Error('the song was not indexed');
  song = id;
});

test.afterAll(async () => {
  await app.close();
});

test('the plain bar until the peaks arrive, then the waveform; the slider seeks as before', async () => {
  await dispatch('playback.playTrack', { trackId: song });
  await dispatch('playback.pause');
  await expect(bar()).toHaveAttribute('data-state', 'paused');
  await expect(seek()).toHaveAttribute('data-state', 'plain');
  await expect(seek().locator('[data-ui="now-playing-waveform"]')).toHaveCount(0);

  await battery(false);
  await expect(seek()).toHaveAttribute('data-state', 'waveform', { timeout: 30_000 });
  await expect(seek().locator('[data-ui="now-playing-waveform"]')).toBeVisible();

  // Played and unplayed: halfway through, the played copy shows the left half.
  await dispatch('player.seek', { to: 45 });
  const played = seek().locator('[data-ui="now-playing-waveform-played"]');
  await expect
    .poll(() =>
      played.evaluate((el) => Number(/^translateX\((\S+)%\)$/.exec(el.style.transform)?.[1])),
    )
    .toBeCloseTo(-50, 0); // the song is 90 s and a few ms of encoder padding

  // A gap where each chapter after the first starts: one bar fewer for each.
  const path = seek().locator('[data-ui="now-playing-waveform"] svg').first().locator('path');
  const width = await seek().evaluate((el) => el.getBoundingClientRect().width);
  const bars = await path.evaluate((el) => el.getAttribute('d')?.match(/M/g)?.length ?? 0);
  expect(bars).toBe(Math.floor(width / 3) - (WAVE_CHAPTERS.length - 1));

  // The time under the pointer names its chapter: 70% of 90 s is 1:03, in the Chorus.
  const box = await seek().boundingBox();
  if (!box) throw new Error('no seek bar');
  await ui.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
  await expect(seek().locator('[data-ui="now-playing-hover-time"]')).toHaveText('1:03 · Chorus');
  await ui.mouse.move(0, 0);

  // The slider is unchanged for the keyboard and screen readers.
  await expect(slider()).toHaveAttribute('aria-valuetext', '45 seconds');
  await expect(slider()).toHaveAttribute('step', '1');
  const engine = await engineWindow(app);
  await slider().focus();
  await ui.keyboard.press('ArrowRight');
  await expect(slider()).toHaveAttribute('aria-valuetext', '46 seconds');
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().currentTime))
    .toBeCloseTo(46, 0);
  await ui.keyboard.press('ArrowLeft');
  await expect(slider()).toHaveAttribute('aria-valuetext', '45 seconds');
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().currentTime))
    .toBeCloseTo(45, 0);
  await ui.keyboard.press('ArrowLeft');
  await expect(slider()).toHaveAttribute('aria-valuetext', '44 seconds');
});

test('Stage view shows the waveform; reduced motion shows it at once; the setting turns it off', async () => {
  await dispatch('view.toggleStage');
  const stage = ui.locator('[data-ui="stage-controls"]');
  await expect(stage.locator('[data-ui="now-playing-waveform"]')).toBeVisible();
  await dispatch('view.closeStage');

  await ui.emulateMedia({ reducedMotion: 'reduce' });
  await expect(ui.locator('html')).toHaveAttribute('data-motion', 'reduced');
  await dispatch('view.toggleStage'); // a new waveform: it grows in, or doesn't
  const grow = await stage
    .locator('[data-ui="now-playing-waveform"]')
    .evaluate((el) => parseFloat(getComputedStyle(el).animationDuration));
  expect(grow).toBeLessThan(0.001);
  await dispatch('view.closeStage');
  await ui.emulateMedia({ reducedMotion: 'no-preference' });

  const set = (value: boolean) =>
    ui.evaluate((v) => window.nusic.settings.set({ id: 'layout.waveform', value: v }), value);
  await set(false);
  await expect(seek()).toHaveAttribute('data-state', 'plain');
  await expect(seek().locator('[data-ui="now-playing-waveform"]')).toHaveCount(0);
  await set(true);
  await expect(seek()).toHaveAttribute('data-state', 'waveform');
});
