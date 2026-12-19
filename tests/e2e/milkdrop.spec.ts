// Milestone 7.2's Milkdrop visualizer (phase-7 §7.2, ADR-477): butterchurn runs only in the
// nusic-viz:// frame. The exit criterion: the frame has a different origin from the UI, no access
// to `window.nusic`, and cannot make network requests. Then: each side hears only the other's
// well-formed messages; the frame draws only while the UI feeds it, so it stops when hidden; and
// it gives way to Canvas2D when its WebGL fails. Its flash test is in visualizers.spec.ts.
import { createSocket, type Socket } from 'node:dgram';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { expect, test, type ElectronApplication, type Frame, type Page } from '@playwright/test';
import { VIZ_BINS } from '../../src/shared/engine-protocol';
import { APP_ORIGIN, VIZ_ORIGIN } from '../../src/shared/constants';
import { MILKDROP_PRESETS } from '../../src/shared/layout';
import { VIZ_FRAME } from '../../src/shared/viz-frame';
import { launch, uiWindow } from './launch';
import { probeNetwork } from './network-probe';

let app: ElectronApplication;
let ui: Page;
let server: Server;
let udp: Socket;
/** Requests and bare TCP connections the server saw, and datagrams the UDP socket got. */
const hits: string[] = [];
let target = '';
let udpPort = 0;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  // Anything the frame manages to send off reaches this.
  server = createServer((req, res) => {
    hits.push(`${req.method ?? ''} ${req.url ?? ''}`);
    res.end('ok');
  });
  server.on('connection', () => hits.push('tcp connection'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  target = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  // WebRTC's STUN goes over UDP; CSP doesn't cover WebRTC (ADR-531).
  udp = createSocket('udp4');
  udp.on('message', () => hits.push('udp datagram'));
  await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
  udpPort = udp.address().port;
  app = await launch();
  ui = await uiWindow(app);
  await ui.setViewportSize({ width: 960, height: 600 });
  // window.open from a page goes to the system browser for http(s) (guards.ts): record instead.
  await app.evaluate(({ shell }) => {
    const opened: string[] = [];
    Object.assign(globalThis, { opened });
    shell.openExternal = (url: string) => {
      opened.push(url);
      return Promise.resolve();
    };
  });
});

test.afterAll(async () => {
  await app.close();
  server.close();
  udp.close();
});

async function set(id: string, value: unknown): Promise<void> {
  await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
    id,
    value,
  ] as const);
}

async function vizFrame(): Promise<Frame> {
  await expect.poll(() => ui.frames().some((f) => f.url().startsWith(`${VIZ_ORIGIN}/`))).toBe(true);
  const frame = ui.frames().find((f) => f.url().startsWith(`${VIZ_ORIGIN}/`));
  if (!frame) throw new Error('no viz frame');
  await frame.waitForLoadState();
  return frame;
}

const webgl2 = (): Promise<boolean> =>
  ui.evaluate(() => document.createElement('canvas').getContext('webgl2') !== null);

test('the Milkdrop frame is another origin, without window.nusic, and cannot reach the network', async () => {
  // The visualizer's frame, held by the test, so this runs with or without WebGL2 (without it the
  // visualizer drops its frame for Canvas2D at once).
  await ui.evaluate(({ src, sandbox }) => {
    const f = document.createElement('iframe');
    f.id = 'probe';
    f.src = src;
    f.setAttribute('sandbox', sandbox);
    document.body.append(f);
  }, VIZ_FRAME);
  const frame = await vizFrame();

  // A different origin: neither side can reach into the other.
  expect(await frame.evaluate(() => location.origin)).toBe(VIZ_ORIGIN);
  expect(VIZ_ORIGIN).not.toBe(APP_ORIGIN);
  expect(new URL(ui.url()).origin === VIZ_ORIGIN).toBe(false);
  expect(
    await ui.evaluate(
      () => (document.getElementById('probe') as HTMLIFrameElement).contentDocument === null,
    ),
  ).toBe(true);

  // No preload, and the UI's bridge is out of reach.
  expect(
    await frame.evaluate(() => {
      const own = 'nusic' in window;
      const reach = (get: () => unknown): string => {
        try {
          get();
          return 'reached';
        } catch {
          return 'blocked';
        }
      };
      const parents = reach(() => (parent as unknown as { nusic: unknown }).nusic);
      const doc = reach(() => parent.document.title);
      return { own, parents, doc };
    }),
  ).toEqual({ own: false, parents: 'blocked', doc: 'blocked' });

  // No network, by any door: fetch, beacon, socket, events, script, style, image, frame, form,
  // popup, WebRTC (here and in a fresh about:blank realm) or leaving for another page. CSP
  // violations are counted; the servers must hear nothing.
  const errors = await probeNetwork(frame, target, udpPort);
  expect(errors.failed).toEqual(expect.arrayContaining(['fetch', 'media fetch', 'import']));
  expect(errors.violations).toBeGreaterThanOrEqual(8);
  expect(errors.popup).toBe(true);
  // Leaving: the frame's own navigation is refused too.
  await frame.evaluate((url) => {
    location.href = `${url}/navigate`;
  }, target);
  await ui.waitForTimeout(1000);
  expect(hits).toEqual([]);
  expect(await app.evaluate(() => (globalThis as unknown as { opened: string[] }).opened)).toEqual(
    [],
  );
  expect(ui.frames().some((f) => f.url().startsWith(target))).toBe(false);
  await ui.evaluate(() => {
    document.getElementById('probe')?.remove();
  });
});

// Each needs a preset to draw. None ships (ADR-556); the next test covers that.
const noPresets = 'no Milkdrop preset ships (ADR-556)';

test('the frame hears only the UI, and the UI only the frame, and only well-formed messages', async () => {
  test.skip(MILKDROP_PRESETS === 0, noPresets);
  test.skip(!(await webgl2()), 'no WebGL2 here: Milkdrop falls back at once');
  await ui.evaluate(() => {
    window.nusicVizDebug.drive('music');
  });
  await set('visualizer.bar', 'milkdrop');
  const viz = ui.locator('[data-ui="now-playing-viz"] [data-ui="visualizer"]');
  await expect(viz).toHaveAttribute('data-state', 'webgl2');
  const frame = await vizFrame();
  const frames = (): Promise<number> => frame.evaluate(() => window.nusicVizFrameDebug.frames());
  await expect.poll(frames).toBeGreaterThan(10);

  // Hidden: the UI stops feeding it, and it stops drawing.
  await ui.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const still = async (): Promise<boolean> => {
    const before = await frames();
    await ui.waitForTimeout(500);
    return (await frames()) === before;
  };
  await expect.poll(still).toBe(true);

  // Malformed, from the wrong window, or to the wrong origin: not drawn.
  const before = await frames();
  await ui.evaluate(
    ([origin, bins]) => {
      const f = document.querySelector<HTMLIFrameElement>('iframe[data-ui="visualizer"]');
      const target = f?.contentWindow;
      const good = {
        type: 'levels',
        timeL: new Uint8Array(bins).fill(128),
        timeR: new Uint8Array(bins).fill(128),
        preset: 1,
        cycle: 0,
      };
      for (const bad of [
        { ...good, preset: 0 },
        { ...good, timeL: new Uint8Array(bins - 1) },
        { ...good, timeR: Array.from({ length: bins }, () => 128) },
        { ...good, extra: 'more' },
        { ...good, type: 'run' },
      ])
        target?.postMessage(bad, origin);
      target?.postMessage(good, 'nusic-app://nusic');
    },
    [VIZ_ORIGIN, VIZ_BINS] as const,
  );
  await frame.evaluate(
    ([bins]) => {
      // From itself, not its parent.
      const good = {
        type: 'levels',
        timeL: new Uint8Array(bins).fill(128),
        timeR: new Uint8Array(bins).fill(128),
        preset: 1,
        cycle: 0,
      };
      window.postMessage(good, '*');
    },
    [VIZ_BINS] as const,
  );
  await ui.waitForTimeout(500);
  expect(await frames()).toBe(before);
  // A good one is drawn: the checks above refused, not the frame.
  await ui.evaluate(
    ([origin, bins]) => {
      document
        .querySelector<HTMLIFrameElement>('iframe[data-ui="visualizer"]')
        ?.contentWindow?.postMessage(
          {
            type: 'levels',
            timeL: new Uint8Array(bins).fill(128),
            timeR: new Uint8Array(bins).fill(128),
            preset: 2,
            cycle: 0,
          },
          origin,
        );
    },
    [VIZ_ORIGIN, VIZ_BINS] as const,
  );
  await expect.poll(frames).toBeGreaterThan(before);

  // The UI hears "failed" only from its frame, well-formed.
  await ui.evaluate(() => {
    window.postMessage({ type: 'failed' }, '*');
  });
  await frame.evaluate(() => {
    parent.postMessage({ type: 'failed', more: 1 }, '*');
    parent.postMessage({ type: 'fail' }, '*');
  });
  await ui.waitForTimeout(500);
  await expect(viz).toHaveAttribute('data-kind', 'milkdrop');
  await ui.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect.poll(still).toBe(false);
  await set('visualizer.bar', 'none');
});

test('Milkdrop gives way to Canvas2D bars when its WebGL fails, and presets step around', async () => {
  test.skip(MILKDROP_PRESETS === 0, noPresets);
  test.skip(!(await webgl2()), 'no WebGL2 here: Milkdrop falls back at once');
  await set('visualizer.bar', 'milkdrop');
  const viz = ui.locator('[data-ui="now-playing-viz"] [data-ui="visualizer"]');
  await expect(viz).toHaveAttribute('data-state', 'webgl2');

  const dispatch = (id: string): Promise<unknown> =>
    ui.evaluate((i) => window.nusic.commands.dispatch({ id: i, args: {}, origin: 'menu' }), id);
  const preset = (): Promise<unknown> =>
    ui.evaluate(async () => {
      const r = await window.nusic.settings.getAll({});
      return r.ok ? r.value['visualizer.milkdropPreset'] : null;
    });
  await dispatch('view.previousPreset');
  await expect.poll(preset).toBe(100);
  await dispatch('view.nextPreset');
  await dispatch('view.nextPreset');
  await expect.poll(preset).toBe(2);
  await set('visualizer.milkdropPreset', 1);

  const frame = await vizFrame();
  await frame.evaluate(() => {
    document
      .querySelector('canvas')
      ?.getContext('webgl2')
      ?.getExtension('WEBGL_lose_context')
      ?.loseContext();
  });
  await expect(viz).toHaveAttribute('data-kind', 'bars');
  await expect(viz).toHaveAttribute('data-state', 'canvas2d');
  await set('visualizer.bar', 'none');
  await ui.evaluate(() => {
    window.nusicVizDebug.drive(null);
  });
});

test('without a preset, Milkdrop is not offered, and its keys, settings and commands do nothing', async () => {
  test.skip(MILKDROP_PRESETS > 0, 'presets ship');
  // No profile can choose it.
  for (const id of ['visualizer.stage', 'visualizer.bar']) {
    const r = await ui.evaluate((i) => window.nusic.settings.set({ id: i, value: 'milkdrop' }), id);
    expect(r.ok).toBe(false);
  }
  // ] and [ change nothing, and fail nothing.
  for (const id of ['view.nextPreset', 'view.previousPreset']) {
    const r = await ui.evaluate(
      (i) => window.nusic.commands.dispatch({ id: i, args: {}, origin: 'menu' }),
      id,
    );
    expect(r.ok).toBe(true);
  }
  // Settings offers every other visualizer, says why Milkdrop is missing, and hides its preset.
  await ui.evaluate(() => {
    window.location.hash = '#/settings';
  });
  for (const id of ['visualizer.stage', 'visualizer.bar']) {
    const row = ui.locator(`[data-setting="${id}"]`);
    await expect(row.getByRole('radio', { name: 'Particles' })).toHaveCount(1);
    await expect(row.getByRole('radio', { name: 'Milkdrop' })).toHaveCount(0);
    await expect(row.locator('[data-ui="setting-unavailable"]')).toContainText(
      'Milkdrop isn’t included',
    );
  }
  await expect(ui.locator('[data-setting="visualizer.milkdropPreset"]')).toHaveCount(0);
  await expect(ui.locator('[data-setting="visualizer.milkdropCycle"]')).toHaveCount(0);

  // Keyboard shortcuts offers no preset keys.
  await ui.evaluate(() => {
    window.location.hash = '#/shortcuts';
  });
  const shortcuts = ui.locator('[data-ui="shortcuts-view"]');
  await expect(shortcuts.getByText('Next visualizer', { exact: true })).toHaveCount(1);
  await expect(shortcuts.getByText(/Milkdrop/)).toHaveCount(0);

  // Nor does the palette, as setting or command.
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'palette.open', args: {}, origin: 'menu' }),
  );
  const input = ui.locator('[data-ui="palette-input"]');
  await expect(input).toBeFocused();
  const options = ui.locator('[data-ui="palette-option"]');
  await input.fill('visualizer');
  await expect(options.filter({ hasText: 'Stage view: visualizer' })).toHaveCount(1);
  await expect(options.filter({ hasText: 'Milkdrop' })).toHaveCount(0);
  await input.fill('milkdrop preset');
  await expect(options.filter({ hasText: 'Milkdrop' })).toHaveCount(0);
  await ui.keyboard.press('Escape');
  await expect(input).toHaveCount(0);
});
