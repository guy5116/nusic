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
  // The plain bar names no chapter: it marks none.
  const plain = await seek().boundingBox();
  if (!plain) throw new Error('no seek bar');
  const hoverTime = seek().locator('[data-ui="now-playing-hover-time"]');
  await ui.mouse.move(plain.x + plain.width * 0.7, plain.y + plain.height / 2);
  await expect(hoverTime).toHaveText('1:03');
  await ui.mouse.move(0, 0);

  await battery(false);
  await expect(seek()).toHaveAttribute('data-state', 'waveform', { timeout: 30_000 });
  await expect(seek().locator('[data-ui="now-playing-waveform"]')).toBeVisible();
  // The bar keeps its height as the waveform comes in, so the transport above it doesn't move.
  expect((await seek().boundingBox())?.height).toBe(plain.height);

  // Played and unplayed: halfway through, the played copy shows the left half, to the bar.
  await dispatch('player.seek', { to: 45 });
  const played = seek().locator('[data-ui="now-playing-waveform-played"]');
  /** How far the played copy is off `share` of the bar, in bars (3 px). */
  const off = (share: number) =>
    played.evaluate((el, s) => {
      const width = Math.round(el.parentElement?.getBoundingClientRect().width ?? 0);
      const x = width + Number(/^translateX\((\S+)px\)$/.exec(el.style.transform)?.[1]);
      return Math.abs(x - s * width) / 3;
    }, share);
  await expect.poll(() => off(0.5)).toBeLessThanOrEqual(1);

  // A gap where each chapter after the first starts: one bar fewer for each.
  const path = seek().locator('[data-ui="now-playing-waveform"] svg').first().locator('path');
  const missing = async (): Promise<number> => {
    const width = Math.round((await seek().boundingBox())?.width ?? 0);
    const bars = await path.evaluate((el) => el.getAttribute('d')?.match(/M/g)?.length ?? 0);
    return Math.floor(width / 3) - bars;
  };
  await expect.poll(missing).toBe(WAVE_CHAPTERS.length - 1);
  const box = await seek().boundingBox();
  if (!box) throw new Error('no seek bar');

  // The time under the pointer names its chapter: 70% of 90 s is 1:03, in the Chorus.
  await ui.mouse.move(box.x + box.width * 0.7, box.y + box.height / 2);
  await expect(hoverTime).toHaveText('1:03 · Chorus');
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

  // Scrubbing: the played part and the time follow the pointer; the song seeks on release.
  const duration = await engine.evaluate(() => window.nusicEngineDebug.state().duration);
  const y = box.y + box.height / 2;
  await ui.mouse.move(box.x + box.width * 0.3, y);
  await ui.mouse.down();
  await ui.mouse.move(box.x + box.width * 0.65, y, { steps: 8 });
  await expect(hoverTime).toHaveText('0:58 · Chorus');
  // The slider's whole second nearest the pointer (its track's own edges decide which).
  await expect.poll(async () => Number(await slider().inputValue())).toBeGreaterThan(55);
  const to = Number(await slider().inputValue());
  expect(to).toBeLessThan(60);
  await expect.poll(() => off(to / duration)).toBeLessThanOrEqual(1);
  expect(await engine.evaluate(() => window.nusicEngineDebug.state().currentTime)).toBeCloseTo(
    44,
    0,
  );
  await ui.mouse.up();
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().currentTime))
    .toBeCloseTo(to, 0);
  await ui.mouse.move(0, 0);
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
