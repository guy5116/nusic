// Milestone 7.2 (phase-7 §7.2): visualizers behind Stage view and in the now-playing bar. The
// engine sends frames only while one draws; one stops drawing when it can't be seen; WebGL2 falls
// back to Canvas2D; reduced motion turns them off; and none changes the light of any part of the
// screen faster than 3 Hz (the frame-difference test on recorded output, ADR-472). Milkdrop is
// recorded inside its own frame, through its limiter (ADR-478), or as the bars it falls back to.
import { copyFileSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { VIZ_ORIGIN } from '../../src/shared/constants';
import type { VizSignal } from '../../src/shared/engine-protocol';
import { OFFERED_VISUALIZERS, type VisualizerKind } from '../../src/shared/layout';
import { maxFlashesPerSecond } from '../../src/renderer/viz/analysis';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

let app: ElectronApplication;
let ui: Page;
let engine: Page;
let song: number;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-viz-')), 'Music');
  mkdirSync(music, { recursive: true });
  copyFileSync(join(fixtureDir, 'noise-8s.wav'), join(music, 'Noise.wav'));
  app = await launch();
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  await ui.setViewportSize({ width: 960, height: 600 });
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
  song = (all.ok ? all.value.ids[0] : undefined) ?? 0;
  await dispatch('player.repeat', { mode: 'one' });
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

async function set(id: string, value: unknown): Promise<void> {
  await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
    id,
    value,
  ] as const);
}

const viz = (place: 'stage' | 'bar') =>
  ui.locator(
    place === 'stage'
      ? '[data-ui="stage"] [data-ui="visualizer"]'
      : '[data-ui="now-playing-viz"] [data-ui="visualizer"]',
  );
const subscribers = (): Promise<string[]> =>
  engine.evaluate(() => window.nusicEngineDebug.state().viz.peers);
const posted = (): Promise<number> =>
  engine.evaluate(() => window.nusicEngineDebug.state().viz.posted);
const frames = (place: 'stage' | 'bar'): Promise<number> =>
  ui.evaluate((p) => window.nusicVizDebug.frames(p), place);

/** Whether `count` stays put for half a second. */
async function still(count: () => Promise<number>): Promise<boolean> {
  const before = await count();
  await ui.waitForTimeout(500);
  return (await count()) === before;
}

async function stage(open: boolean): Promise<void> {
  await dispatch(open ? 'view.toggleStage' : 'view.closeStage');
  await expect(ui.locator('[data-ui="stage"]')).toHaveCount(open ? 1 : 0);
}

test('the engine sends frames only while a visualizer draws, and it draws them', async () => {
  await dispatch('playback.playTrack', { trackId: song });
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'playing');
  expect(await subscribers()).toEqual([]);
  expect(await still(posted)).toBe(true);

  await set('visualizer.bar', 'bars');
  await expect(viz('bar')).toHaveAttribute('data-state', 'canvas2d');
  await expect.poll(subscribers).toEqual(['ui']);
  await expect
    .poll(async () => (await still(posted)) || (await still(() => frames('bar'))))
    .toBe(false);
  // Real music lights the bars: the canvas isn't blank.
  await expect
    .poll(() =>
      viz('bar').evaluate((c: HTMLCanvasElement) => {
        const px = c.getContext('2d')?.getImageData(0, 0, c.width, c.height).data ?? [];
        return [...px].some((v, i) => i % 4 === 3 && v > 0);
      }),
    )
    .toBe(true);

  await set('visualizer.bar', 'none');
  await expect(viz('bar')).toHaveCount(0);
  await expect.poll(subscribers).toEqual([]);
  await expect.poll(() => still(posted)).toBe(true);
});

test('a visualizer stops drawing when it cannot be seen', async () => {
  await set('visualizer.bar', 'bars');
  await expect.poll(() => still(() => frames('bar'))).toBe(false);
  // Stage covers the bar: its visualizer stops, and with none in Stage so do the engine's frames.
  await stage(true);
  await expect.poll(() => still(() => frames('bar'))).toBe(true);
  await expect.poll(subscribers).toEqual([]);
  await stage(false);
  await expect.poll(() => still(() => frames('bar'))).toBe(false);

  // A hidden window (minimized, or in another workspace) draws nothing.
  const hide = (hidden: boolean) =>
    ui.evaluate((h) => {
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
      document.dispatchEvent(new Event('visibilitychange'));
    }, hidden);
  await hide(true);
  await expect.poll(() => still(() => frames('bar'))).toBe(true);
  await expect.poll(subscribers).toEqual([]);
  await hide(false);
  await ui.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
  });
  await expect.poll(() => still(() => frames('bar'))).toBe(false);
  await set('visualizer.bar', 'none');
});

test('the frame-rate cap limits how often a visualizer draws', async () => {
  await ui.evaluate(() => {
    window.nusicVizDebug.drive('music');
  });
  await set('visualizer.bar', 'bars');
  await expect.poll(() => still(() => frames('bar'))).toBe(false);
  const rate = async (): Promise<number> => {
    const before = await frames('bar');
    await ui.waitForTimeout(2000);
    return ((await frames('bar')) - before) / 2;
  };
  await set('visualizer.maxFps', 15);
  await ui.waitForTimeout(200);
  expect(await rate()).toBeLessThanOrEqual(16);
  // Just under the display's rate: still at most the cap, not every display frame.
  await set('visualizer.maxFps', 55);
  await ui.waitForTimeout(200);
  expect(await rate()).toBeLessThanOrEqual(56);
  await set('visualizer.maxFps', 144);
  await ui.waitForTimeout(200);
  // At least the display's 60 Hz, or near it on a loaded machine.
  expect(await rate()).toBeGreaterThan(40);
  await set('visualizer.bar', 'none');
  await ui.evaluate(() => {
    window.nusicVizDebug.drive(null);
  });
});

test('the spectrogram draws with WebGL2, and with Canvas2D where WebGL2 is unavailable', async () => {
  await set('visualizer.stage', 'spectrogram');
  await stage(true);
  const webgl2 = await ui.evaluate(
    () => document.createElement('canvas').getContext('webgl2') !== null,
  );
  test.info().annotations.push({
    type: 'spectrogram',
    description: webgl2 ? 'webgl2' : 'canvas2d only: no WebGL2 on this machine',
  });
  await expect(viz('stage')).toHaveAttribute('data-state', webgl2 ? 'webgl2' : 'canvas2d');
  await expect.poll(() => still(() => frames('stage'))).toBe(false);
  if (webgl2) {
    // A lost context (a GPU reset) gives way to Canvas2D.
    await viz('stage').evaluate((c) => {
      (c as HTMLCanvasElement)
        .getContext('webgl2')
        ?.getExtension('WEBGL_lose_context')
        ?.loseContext();
    });
    await expect(viz('stage')).toHaveAttribute('data-state', 'canvas2d');
    await expect.poll(() => still(() => frames('stage'))).toBe(false);
  }
  await stage(false);

  // A system without WebGL2: the context can't be had.
  await ui.evaluate(() => {
    const proto = HTMLCanvasElement.prototype;
    const saved = Object.getOwnPropertyDescriptor(proto, 'getContext');
    const real = saved?.value as (this: HTMLCanvasElement, ...a: unknown[]) => unknown;
    Object.defineProperty(proto, 'getContext', {
      configurable: true,
      writable: true,
      value(this: HTMLCanvasElement, id: string, ...rest: unknown[]) {
        return id === 'webgl2' ? null : real.call(this, id, ...rest);
      },
    });
    Object.defineProperty(window, 'restoreGetContext', {
      configurable: true,
      value: () => {
        if (saved) Object.defineProperty(proto, 'getContext', saved);
      },
    });
  });
  await stage(true);
  await expect(viz('stage')).toHaveAttribute('data-state', 'canvas2d');
  await expect.poll(() => still(() => frames('stage'))).toBe(false);
  await stage(false);
  await ui.evaluate(() => {
    (window as unknown as { restoreGetContext: () => void }).restoreGetContext();
  });
  await set('visualizer.stage', 'none');
});

test('reduced motion turns the visualizers off', async () => {
  await set('visualizer.stage', 'bars');
  await set('visualizer.bar', 'bars');
  await stage(true);
  await expect(viz('stage')).toHaveCount(1);
  await set('appearance.motion', 'reduced');
  await expect(ui.locator('[data-ui="visualizer"]')).toHaveCount(0);
  await expect.poll(subscribers).toEqual([]);
  // Following the system's wish, as by default.
  await set('appearance.motion', 'auto');
  await expect(viz('stage')).toHaveCount(1);
  await ui.emulateMedia({ reducedMotion: 'reduce' });
  await expect(ui.locator('[data-ui="visualizer"]')).toHaveCount(0);
  await ui.emulateMedia({ reducedMotion: 'no-preference' });
  await expect(viz('stage')).toHaveCount(1);
  await stage(false);
  await set('visualizer.stage', 'none');
  await set('visualizer.bar', 'none');
});

/**
 * Each visualizer under each worst case: a strobe at 10 Hz and at 4 Hz (just over the limit, where
 * smoothing holds back least), lows and highs in turn, and chaos.
 */
const signals: [VizSignal, number][] = [
  ['gated', 10],
  ['gated', 4],
  ['alternate', 6],
  ['random', 10],
];
// Milkdrop only while a preset ships (ADR-556).
const kinds = OFFERED_VISUALIZERS.filter((k): k is VisualizerKind => k !== 'none');

/** `kind` drawing at `place`: Milkdrop once its frame is ready, or as bars where it can't be. */
async function shows(place: 'stage' | 'bar', kind: VisualizerKind): Promise<void> {
  if (kind !== 'milkdrop') {
    await expect(viz(place)).toHaveAttribute('data-kind', kind);
    return;
  }
  await expect(viz(place)).toHaveAttribute('data-state', /webgl2|canvas2d/);
  const webgl2 = await ui.evaluate(
    () => document.createElement('canvas').getContext('webgl2') !== null,
  );
  if (webgl2) await expect(viz(place)).toHaveAttribute('data-kind', 'milkdrop');
  else
    test.info().annotations.push({
      type: 'milkdrop',
      description: 'recorded as bars only: no WebGL2 on this machine',
    });
}

test('no visualizer changes the light of any part of the screen faster than 3 Hz', async () => {
  // Milkdrop's 120 steps take half a minute a signal on software WebGL2.
  test.setTimeout(600_000);
  await dispatch('playback.pause');
  const failures: string[] = [];
  const check = async (place: 'stage' | 'bar', label: string): Promise<void> => {
    for (const [signal, hz] of signals) {
      await ui.evaluate(
        ([s, h]) => {
          window.nusicVizDebug.drive(s, h);
        },
        [signal, hz] as const,
      );
      await ui.waitForTimeout(300);
      const frame = ui.frames().find((f) => f.url().startsWith(`${VIZ_ORIGIN}/`));
      const { t, tiles } =
        (await viz(place).getAttribute('data-kind')) === 'milkdrop' && frame
          ? // 2 s at 60 fps on the frame's own clock: software WebGL2 (CI) draws a few a second.
            await frame.evaluate(([s, h]) => window.nusicVizFrameDebug.step(s, h, 120, 1 / 60), [
              signal,
              hz,
            ] as const)
          : await ui.evaluate((p) => window.nusicVizDebug.record(p, 2000), place);
      expect(t.length, `${label} drew`).toBeGreaterThan(30);
      for (const [k, lum] of tiles.entries()) {
        const flashes = maxFlashesPerSecond(t, lum);
        if (flashes > 3)
          failures.push(
            `${label} ${signal} ${String(hz)} Hz: area ${String(k)}, ${String(flashes)}/s`,
          );
      }
    }
  };
  await stage(true);
  for (const kind of kinds) {
    await set('visualizer.stage', kind);
    await shows('stage', kind);
    await check('stage', `${kind} (${(await viz('stage').getAttribute('data-state')) ?? ''})`);
  }
  await stage(false);
  await set('visualizer.stage', 'none');
  for (const kind of kinds) {
    await set('visualizer.bar', kind);
    await shows('bar', kind);
    await check(
      'bar',
      `${kind} in the bar (${(await viz('bar').getAttribute('data-state')) ?? ''})`,
    );
  }
  await set('visualizer.bar', 'none');
  await ui.evaluate(() => {
    window.nusicVizDebug.drive(null);
  });
  expect(failures).toEqual([]);
});

const glow = (place: 'stage' | 'bar') =>
  ui.locator(
    place === 'stage'
      ? '[data-ui="stage-controls"] [data-ui="beat-glow"]'
      : '[data-ui="now-playing"] [data-ui="beat-glow"]',
  );

/** Plays the song (the glow rests while nothing plays). */
async function play(): Promise<void> {
  await dispatch('playback.playTrack', { trackId: song });
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'playing');
}

test('the beat glow is off by default, and listens only while it is on, plays and is seen', async () => {
  await play();
  // Off by default (7.5): no glow, no frames.
  await expect(ui.locator('[data-ui="beat-glow"]')).toHaveCount(0);
  await expect.poll(subscribers).toEqual([]);
  await set('appearance.beatGlow', true);
  await expect(glow('bar')).toHaveCount(1);
  await expect.poll(subscribers).toEqual(['ui']);
  await dispatch('playback.pause');
  await expect.poll(subscribers).toEqual([]);
  await play();
  await expect.poll(subscribers).toEqual(['ui']);
  // Stage covers the bar's; Stage's own rests while its controls are faded out.
  await set('stage.idleSeconds', 1);
  await stage(true);
  await expect(glow('stage')).toHaveCount(1);
  await expect.poll(subscribers).toEqual([]);
  await ui.mouse.move(400, 300);
  await ui.mouse.move(420, 310);
  await expect.poll(subscribers).toEqual(['ui']);
  await expect.poll(subscribers).toEqual([]);
  await stage(false);
  await set('stage.idleSeconds', 3);
  await expect.poll(subscribers).toEqual(['ui']);
  // Reduced motion takes it away.
  await set('appearance.motion', 'reduced');
  await expect(ui.locator('[data-ui="beat-glow"]')).toHaveCount(0);
  await expect.poll(subscribers).toEqual([]);
  await set('appearance.motion', 'auto');
  await expect.poll(subscribers).toEqual(['ui']);
  await set('appearance.beatGlow', false);
  await expect(ui.locator('[data-ui="beat-glow"]')).toHaveCount(0);
  await expect.poll(subscribers).toEqual([]);
  await dispatch('playback.pause');
});

/**
 * The least turn in the glow's light that counts: about a quarter of its whole swing in the
 * busiest area. The glow is far too faint to flash by WCAG's 0.1 even unpaced, and its rule is
 * stricter: it never changes faster than 3 Hz at all (ADR-506).
 */
const GLOW_STEP = 0.004;

/**
 * The glow's light on screen for `ms`: its box captured from the window as fast as it comes, each
 * pixel's relative luminance in linear light, over 25 overlapping areas as `record` takes them on
 * a canvas (a 6×6 grid, each window of 2×2 cells one area).
 */
async function recordGlow(
  place: 'stage' | 'bar',
  ms: number,
): Promise<{ t: number[]; tiles: number[][] }> {
  const rect = await glow(place).evaluate((el) => {
    const r = el.getBoundingClientRect();
    return {
      x: Math.round(r.x),
      y: Math.round(r.y),
      width: Math.round(r.width),
      height: Math.round(r.height),
    };
  });
  return app.evaluate(
    async ({ BrowserWindow }, [r, span]) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('/renderer/'),
      );
      if (!win) throw new Error('no UI window');
      const linear = Array.from({ length: 256 }, (_, c) => {
        const v = c / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      const CELLS = 6;
      const SPAN = CELLS - 1;
      const t: number[] = [];
      const tiles: number[][] = Array.from({ length: SPAN * SPAN }, () => []);
      const end = Date.now() + span;
      while (Date.now() < end) {
        const image = await win.webContents.capturePage(r);
        const { width, height } = image.getSize();
        const px = image.toBitmap(); // BGRA
        const sum = new Float64Array(CELLS * CELLS);
        const count = new Float64Array(CELLS * CELLS);
        for (let y = 0; y < height; y++)
          for (let x = 0; x < width; x++) {
            const i = (y * width + x) * 4;
            const c = Math.floor((y * CELLS) / height) * CELLS + Math.floor((x * CELLS) / width);
            sum[c] =
              (sum[c] ?? 0) +
              0.2126 * (linear[px[i + 2] ?? 0] ?? 0) +
              0.7152 * (linear[px[i + 1] ?? 0] ?? 0) +
              0.0722 * (linear[px[i] ?? 0] ?? 0);
            count[c] = (count[c] ?? 0) + 1;
          }
        t.push(Date.now());
        for (let wy = 0; wy < SPAN; wy++)
          for (let wx = 0; wx < SPAN; wx++) {
            let s = 0;
            let k = 0;
            for (const d of [0, 1, CELLS, CELLS + 1]) {
              s += sum[wy * CELLS + wx + d] ?? 0;
              k += count[wy * CELLS + wx + d] ?? 0;
            }
            tiles[wy * SPAN + wx]?.push(k > 0 ? s / k : 0);
          }
      }
      return { t, tiles };
    },
    [rect, ms] as const,
  );
}

/** The most turns of the glow's light per second in any area, under each signal, over 3 only. */
async function glowOver3(place: 'stage' | 'bar', label: string): Promise<string[]> {
  const out: string[] = [];
  for (const [signal, hz] of signals) {
    await ui.evaluate(
      ([s, h]) => {
        window.nusicVizDebug.drive(s, h);
      },
      [signal, hz] as const,
    );
    await ui.waitForTimeout(500);
    const { t, tiles } = await recordGlow(place, 2000);
    expect(t.length, `${label} captured`).toBeGreaterThan(60);
    const most = Math.max(...tiles.map((lum) => maxFlashesPerSecond(t, lum, GLOW_STEP)));
    if (most > 3) out.push(`${label} ${signal} ${String(hz)} Hz: ${String(most)}/s`);
  }
  return out;
}

/** A theme's glide for the glow (`--dur-beat`), or the default with null. */
async function glide(value: string | null): Promise<void> {
  await ui.evaluate((v) => {
    if (v === null) document.documentElement.style.removeProperty('--dur-beat');
    else document.documentElement.style.setProperty('--dur-beat', v);
  }, value);
}

test('the beat glow changes its light no faster than 3 Hz, and the test catches one that does', async () => {
  test.setTimeout(300_000);
  await set('stage.idleSeconds', 0);
  await play();
  await set('appearance.beatGlow', true);
  await expect(glow('bar')).toHaveCount(1);
  // With the default glide, and with none (a theme may set --dur-beat: 0ms): the pace holds alone.
  const failures: string[] = [];
  for (const value of [null, '0ms']) {
    await glide(value);
    const label = value === null ? '' : ` (--dur-beat ${value})`;
    failures.push(...(await glowOver3('bar', `the bar${label}`)));
    await stage(true);
    failures.push(...(await glowOver3('stage', `Stage${label}`)));
    await stage(false);
  }
  expect(failures).toEqual([]);

  // Without its pace (a new level every frame), under that theme, the same measure fails.
  await set('appearance.beatGlow', false);
  await ui.evaluate(() => {
    window.nusicVizDebug.beatUnpaced(true);
  });
  await set('appearance.beatGlow', true);
  await expect(glow('bar')).toHaveCount(1);
  expect(await glowOver3('bar', 'unpaced')).not.toEqual([]);

  await glide(null);
  await ui.evaluate(() => {
    window.nusicVizDebug.beatUnpaced(false);
    window.nusicVizDebug.drive(null);
  });
  await set('appearance.beatGlow', false);
  await set('stage.idleSeconds', 3);
  await dispatch('playback.pause');
});

test('V in Stage view moves to the next visualizer', async () => {
  await stage(true);
  await ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await ui.keyboard.press('v');
  await expect(viz('stage')).toHaveAttribute('data-kind', 'bars');
  await ui.keyboard.press('v');
  await expect(viz('stage')).toHaveAttribute('data-kind', 'mirrored');
  await set('visualizer.stage', 'none');
  await stage(false);
});
