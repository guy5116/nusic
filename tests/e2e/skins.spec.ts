// Milestone 7.4 (phase-7 §7.4): now-playing skins. The palette and Settings choose one; the bar
// and Stage view show it with the cover from the cover pipeline. What turns turns only while the
// song plays and the page shows, never with reduced motion, and no region of a skin flashes faster
// than 3 Hz (security.md §8), checked frame by frame on a busy cover.
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const audio = join(import.meta.dirname, '../fixtures/generated/audio');

let app: ElectronApplication;
let ui: Page;
let song: number;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-skins-')), 'Music');
  // A 180 s song whose folder cover is ffmpeg's test pattern: bars from dark blue to yellow.
  mkdirSync(join(music, 'Bars'), { recursive: true });
  copyFileSync(join(audio, 'seek.flac'), join(music, 'Bars/Bars.flac'));
  copyFileSync(join(audio, 'cover.jpg'), join(music, 'Bars/cover.jpg'));
  app = await launch();
  ui = await uiWindow(app);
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
  const all = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  const id = all.ok ? all.value.ids[0] : undefined;
  if (id === undefined) throw new Error('no song');
  song = id;
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

const barSkin = (): Locator => ui.locator('[data-ui="now-playing-art"] [data-ui="skin"]');
const stageSkin = (): Locator => ui.locator('[data-ui="stage-art"] [data-ui="skin"]');

/** Play states of the skin's CSS animations: what turns. */
const turning = (skin: Locator): Promise<string[]> =>
  skin.evaluate((el) =>
    el
      .getAnimations({ subtree: true })
      .filter((a) => a instanceof CSSAnimation)
      .map((a) => a.playState),
  );

/** The tonearm's angle in degrees, from its computed transform. */
const armAngle = (skin: Locator): Promise<number> =>
  skin.locator('[data-ui="skin-arm"]').evaluate((el) => {
    const m = new DOMMatrix(getComputedStyle(el).transform);
    return Math.round((Math.atan2(m.b, m.a) * 180) / Math.PI);
  });

async function setSkin(skin: string): Promise<void> {
  await dispatch('view.setSkin', { skin });
  await expect(barSkin()).toHaveAttribute('data-skin', skin);
}

/** Loads the song, paused at `at` seconds. */
async function load(at: number): Promise<void> {
  await dispatch('playback.playTrack', { trackId: song });
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'playing');
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
  await dispatch('player.seek', { to: at });
  await expect(ui.locator('[data-ui="now-playing-elapsed"]')).toHaveText(
    `${String(Math.floor(at / 60))}:${String(at % 60).padStart(2, '0')}`,
  );
}

test('the palette chooses a skin; with nothing loaded the arm rests off the record', async () => {
  await expect(ui.locator('[data-ui="now-playing-art"] [data-ui="art"]')).toBeVisible();
  await expect(barSkin()).toHaveCount(0);
  await ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await ui.keyboard.press('Control+k');
  await ui.keyboard.type('skin vinyl');
  const active = ui.locator('[data-ui="palette-option"][aria-selected="true"]');
  await expect(active).toContainText('Now-playing skin: vinyl record');
  await ui.keyboard.press('Enter');
  await expect(barSkin()).toHaveAttribute('data-skin', 'vinyl');
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['appearance.skin'] : null;
    })
    .toBe('vinyl');
  await expect(barSkin()).toHaveAttribute('data-state', 'idle');
  // The bar is too small for the tonearm; Stage view shows it.
  await expect(barSkin().locator('[data-ui="skin-arm"]')).toBeHidden();
  await dispatch('view.toggleStage');
  await expect(stageSkin()).toHaveAttribute('data-skin', 'vinyl');
  await expect.poll(() => armAngle(stageSkin())).toBe(-6);
  await dispatch('view.closeStage');
});

test('the record turns only while playing and shown; the arm follows the song', async () => {
  await load(90);
  const skin = barSkin();
  await expect(skin).toHaveAttribute('data-state', 'paused');
  // The cover comes from the cover pipeline, never a path.
  await expect(skin.locator('[data-ui="art"]')).toHaveAttribute(
    'src',
    /^nusic-media:\/\/art\/[0-9a-f]{64}\/256$/,
  );
  expect(await turning(skin)).toEqual(['paused']);
  await dispatch('view.toggleStage');
  await expect.poll(() => armAngle(stageSkin())).toBe(12); // half of 23°
  await dispatch('view.closeStage');

  await dispatch('playback.play');
  await expect(skin).toHaveAttribute('data-state', 'playing');
  await expect.poll(() => turning(skin)).toEqual(['running']);
  // Minimized, hidden in the tray or occluded: the page is hidden, and nothing turns.
  const visibility = (hidden: boolean) =>
    ui.evaluate((h) => {
      if (h)
        Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
      else Reflect.deleteProperty(document, 'visibilityState');
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await visibility(true);
  await expect(skin).toHaveAttribute('data-state', 'paused');
  await expect.poll(() => turning(skin)).toEqual(['paused']);
  await visibility(false);
  await expect.poll(() => turning(skin)).toEqual(['running']);
  // Stage view covers the bar: Stage's record turns, the bar's waits.
  await dispatch('view.toggleStage');
  await expect.poll(() => turning(stageSkin())).toEqual(['running']);
  await expect.poll(() => turning(skin)).toEqual(['paused']);
  await dispatch('view.closeStage');
  await expect.poll(() => turning(skin)).toEqual(['running']);
  // Reduced motion, from the system or the setting: nothing turns at all.
  await ui.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => turning(skin)).toEqual([]);
  await ui.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(() => turning(skin)).toEqual(['running']);
  await ui.evaluate(() => window.nusic.settings.set({ id: 'appearance.motion', value: 'none' }));
  await expect.poll(() => turning(skin)).toEqual([]);
  await ui.evaluate(() => window.nusic.settings.set({ id: 'appearance.motion', value: 'auto' }));
  await expect.poll(() => turning(skin)).toEqual(['running']);

  // Paused, nothing in the window animates, so nothing draws frames.
  await dispatch('playback.pause');
  await expect
    .poll(() =>
      ui.evaluate(() => document.getAnimations().filter((a) => a.playState === 'running').length),
    )
    .toBe(0);
});

test('the cassette moves tape from reel to reel and counts; the CD and minimal show the cover', async () => {
  await setSkin('cassette');
  await load(45);
  const skin = barSkin();
  await expect(skin.locator('[data-ui="skin-cassette"] [data-ui="art"]')).toBeVisible();
  expect(await turning(skin)).toEqual(['paused', 'paused']);
  // A quarter played: a quarter of the tape's area has moved to the right reel.
  const pack = (side: string) =>
    skin
      .locator(`[data-ui="skin-reel"][data-side="${side}"] > :first-child`)
      .evaluate((el) => Number(getComputedStyle(el).scale));
  await expect.poll(() => pack('left')).toBeCloseTo(Math.sqrt(0.12 + 0.88 * 0.75), 2);
  await expect.poll(() => pack('right')).toBeCloseTo(Math.sqrt(0.12 + 0.88 * 0.25), 2);
  // The counter is under the cassette in Stage view (the bar is too small for it).
  await dispatch('view.toggleStage');
  await expect(stageSkin().locator('[data-ui="skin-counter"]')).toHaveText('045');
  await expect(stageSkin().locator('[data-ui="art"]')).toHaveAttribute('src', /\/1024$/);
  await expect(barSkin().locator('[data-ui="skin-counter"]')).toBeHidden();

  await setSkin('cd');
  await expect(stageSkin().locator('[data-ui="skin-cd"] [data-ui="art"]')).toBeVisible();
  expect(await turning(stageSkin())).toEqual(['paused']);
  await setSkin('minimal');
  await expect(stageSkin().locator('[data-ui="skin-ring"]')).toBeVisible();
  expect(await turning(stageSkin())).toEqual([]);
  // Album art again: the cover as 7.1 showed it.
  await dispatch('view.setSkin', { skin: 'cover' });
  await expect(stageSkin()).toHaveCount(0);
  await expect(ui.locator('[data-ui="stage-art"] > [data-ui="art"]')).toBeVisible();
  await dispatch('view.closeStage');
});

/** Mean relative luminance (0–1) of the whole rect and of its four quarters, from the screen. */
function luminance(rect: { x: number; y: number; width: number; height: number }) {
  return app.evaluate(async ({ BrowserWindow }, r) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/renderer/'),
    );
    if (!win) throw new Error('no UI window');
    const image = await win.webContents.capturePage(r);
    const { width, height } = image.getSize();
    const px = image.toBitmap(); // BGRA
    const linear = Array.from({ length: 256 }, (_, c) => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
    });
    const sum = [0, 0, 0, 0, 0];
    const count = [0, 0, 0, 0, 0];
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const i = (y * width + x) * 4;
        const l =
          0.2126 * (linear[px[i + 2] ?? 0] ?? 0) +
          0.7152 * (linear[px[i + 1] ?? 0] ?? 0) +
          0.0722 * (linear[px[i] ?? 0] ?? 0);
        const q = 1 + (y < height / 2 ? 0 : 2) + (x < width / 2 ? 0 : 1);
        sum[0] = (sum[0] ?? 0) + l;
        sum[q] = (sum[q] ?? 0) + l;
        count[0] = (count[0] ?? 0) + 1;
        count[q] = (count[q] ?? 0) + 1;
      }
    return sum.map((s, k) => s / (count[k] ?? 1));
  }, rect);
}

/**
 * The most flashes in any one second: a flash is a pair of opposing changes of at least 0.1 in
 * relative luminance (WCAG 2.3.1's general flash, without its "darker than 0.8" condition).
 */
function flashesPerSecond(series: readonly number[], fps: number): number {
  const changes: number[] = [];
  let extreme = series[0] ?? 0;
  let dir = 0;
  series.forEach((v, i) => {
    const up = v - extreme >= 0.1;
    const down = extreme - v >= 0.1;
    if ((up && dir !== 1) || (down && dir !== -1)) {
      changes.push(i);
      dir = up ? 1 : -1;
      extreme = v;
    } else if ((dir === 1 && v > extreme) || (dir === -1 && v < extreme)) extreme = v;
  });
  let most = 0;
  changes.forEach((start, k) => {
    const within = changes.slice(k).filter((f) => f < start + fps).length;
    most = Math.max(most, Math.floor(within / 2));
  });
  return most;
}

test('no part of a turning skin flashes faster than 3 Hz (frame by frame)', async () => {
  // 180 captured frames (three skins, two seconds at 30 fps): slow on CI's Linux runner.
  test.setTimeout(240_000);
  expect(flashesPerSecond([0, 0.5, 0, 0.5, 0, 0.5, 0, 0.5, 0], 8)).toBe(4);
  expect(flashesPerSecond([0, 0.05, 0, 0.05, 0, 0.05], 6)).toBe(0);
  await load(30);
  await dispatch('view.toggleStage');
  const fps = 30;
  for (const id of ['vinyl', 'cassette', 'cd']) {
    await setSkin(id);
    const skin = stageSkin();
    await expect(skin).toHaveAttribute('data-skin', id);
    // One turn takes at least the floor, even when a theme asks for a faster --dur-spin.
    const floor = { vinyl: 1800, cassette: 2500, cd: 3000 }[id] ?? Infinity;
    const durations = () =>
      skin.evaluate((el) =>
        el
          .getAnimations({ subtree: true })
          .filter((a) => a instanceof CSSAnimation)
          .map((a) => Number(a.effect?.getComputedTiming().duration)),
      );
    for (const spin of [null, '0.1s']) {
      await ui.evaluate((v) => {
        if (v) document.documentElement.style.setProperty('--dur-spin', v);
        else document.documentElement.style.removeProperty('--dur-spin');
      }, spin);
      const ms = await durations();
      expect(ms.length, id).toBeGreaterThan(0);
      for (const d of ms)
        expect(d, `${id} at --dur-spin ${String(spin)}`).toBeGreaterThanOrEqual(floor);
    }
    await ui.evaluate(() => document.documentElement.style.removeProperty('--dur-spin'));
    const box = await skin.boundingBox();
    if (!box) throw new Error('no skin');
    const rect = {
      x: Math.round(box.x),
      y: Math.round(box.y),
      width: Math.round(box.width),
      height: Math.round(box.height),
    };
    // Two seconds of turning, frame by frame: each animation moved to the frame's time.
    const frames: number[][] = [];
    for (let f = 0; f < fps * 2; f++) {
      await skin.evaluate(
        async (el, ms) => {
          for (const a of el.getAnimations({ subtree: true }))
            if (a instanceof CSSAnimation) a.currentTime = ms;
          await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        },
        (f * 1000) / fps,
      );
      frames.push(await luminance(rect));
    }
    for (let region = 0; region < 5; region++) {
      const series = frames.map((l) => l[region] ?? 0);
      expect(flashesPerSecond(series, fps), `${id}, region ${String(region)}`).toBeLessThanOrEqual(
        3,
      );
    }
    // The frames did change: the cover turned under the capture.
    if (id !== 'cassette') {
      const spread = Math.max(
        ...[1, 2, 3, 4].map((q) => {
          const s = frames.map((l) => l[q] ?? 0);
          return Math.max(...s) - Math.min(...s);
        }),
      );
      expect(spread, id).toBeGreaterThan(0.002);
    }
  }
  await dispatch('view.closeStage');
});
