// Milestone 7.4's stretch goal (phase-7 §7.4, ADR-494–498): classic Winamp skins through Webamp.
// A `.wsz` is an untrusted zip: main checks it and keeps its own copy; Webamp draws it in a
// nusic-viz://skin frame that is its own origin and process, has no `window.nusic`, and can't
// reach the network. Webamp plays nothing: its buttons and sliders are Nusic's transport, in
// Stage view only. Its visualizer stays off; reduced motion holds it still; nothing flashes.
import { createHash } from 'node:crypto';
import { createSocket, type Socket } from 'node:dgram';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  expect,
  test,
  type ElectronApplication,
  type Frame,
  type FrameLocator,
  type Locator,
  type Page,
} from '@playwright/test';
import { APP_ORIGIN, SKIN_ORIGIN, VIZ_ORIGIN } from '../../src/shared/constants';
import type { SkinFrameDebug } from '../../src/shared/skin-frame';
import { SKIN_FRAME } from '../../src/shared/skin-frame';
import { makeZip } from '../../src/main/tools/zip.fixture';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';
import { probeNetwork } from './network-probe';
import { testSkin } from './wsz';

declare global {
  interface Window {
    /** In the classic-skin frame (nusic-viz://skin). */
    nusicSkinFrameDebug: SkinFrameDebug;
  }
}

let app: ElectronApplication;
let ui: Page;
let engine: Page;
let userData: string;
let skins: string;
let skinId: string;
let songs: number[];
let server: Server;
let udp: Socket;
/** Requests and bare TCP connections the server saw, and datagrams the UDP socket got. */
const hits: string[] = [];
let target = '';
let udpPort = 0;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  server = createServer((req, res) => {
    hits.push(`${req.method ?? ''} ${req.url ?? ''}`);
    res.end('ok');
  });
  server.on('connection', () => hits.push('tcp connection'));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  target = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  udp = createSocket('udp4');
  udp.on('message', () => hits.push('udp datagram'));
  await new Promise<void>((done) => udp.bind(0, '127.0.0.1', done));
  udpPort = udp.address().port;

  const base = mkdtempSync(join(tmpdir(), 'nusic-e2e-classic-'));
  const music = join(base, 'Music');
  for (const [dir, file] of [
    ['A', 'seek.flac'],
    ['B', 'sine.flac'],
  ] as const) {
    mkdirSync(join(music, dir), { recursive: true });
    copyFileSync(join(fixtureDir, file), join(music, dir, file));
  }
  copyFileSync(join(fixtureDir, 'cover.jpg'), join(music, 'A/cover.jpg'));
  skins = join(base, 'skins');
  mkdirSync(skins);
  userData = join(base, 'profile');
  app = await launch({ userData });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  await ui.setViewportSize({ width: 1100, height: 700 });
  await pick(music);
  await dispatch('library.addFolder', { mode: 'watched' });
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok && r.value.tracks === 2 && r.value.roots.every((x) => x.scan === null);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  const all = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  songs = all.ok ? [...all.value.ids] : [];
  expect(songs).toHaveLength(2);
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

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** The next open dialog picks `path`. */
const pick = (path: string): Promise<void> =>
  app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [p] });
  }, path);

const setting = async (id: string): Promise<unknown> => {
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return all.ok ? all.value[id] : undefined;
};

const set = (id: string, value: unknown): Promise<unknown> =>
  ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [id, value] as const);

const deck = () => engine.evaluate(() => window.nusicEngineDebug.state());

const barSkin = (): Locator => ui.locator('[data-ui="now-playing-art"] [data-ui="skin"]');
const stageSkin = (): Locator => ui.locator('[data-ui="stage-art"] [data-ui="skin"]');
const stageFrame = (): FrameLocator => stageSkin().locator('iframe').contentFrame();

/** The Frame behind an iframe locator, once its page has loaded. */
async function frameOf(iframe: Locator): Promise<Frame> {
  const frame = await (await iframe.elementHandle()).contentFrame();
  if (!frame) throw new Error('no frame');
  await frame.waitForLoadState();
  return frame;
}
const webamp = (frame: Frame): Promise<ReturnType<SkinFrameDebug['state']>> =>
  frame.evaluate(() => window.nusicSkinFrameDebug.state());

/** Writes `bytes` as a .wsz and runs skin.import on it through the stubbed dialog. */
async function importSkin(
  name: string,
  bytes: Buffer,
): Promise<{ ok: boolean; error?: { messageKey: string } }> {
  const file = join(skins, name);
  writeFileSync(file, bytes);
  await pick(file);
  return (await dispatch('skin.import')) as { ok: boolean; error?: { messageKey: string } };
}

test('import refuses what isn’t a skin, and copies one that is into the profile', async () => {
  const notSkin = await importSkin('readme.wsz', testSkin().subarray(0, 0));
  expect(notSkin).toMatchObject({ ok: false, error: { messageKey: 'error.skin.archive' } });
  const noMain = makeZip([{ name: 'pledit.txt', data: '[Text]' }]);
  expect(await importSkin('nomain.wsz', noMain)).toMatchObject({
    ok: false,
    error: { messageKey: 'error.skin.notSkin' },
  });
  expect(await setting('appearance.classicSkin')).toBeNull();

  const bytes = testSkin();
  skinId = createHash('sha256').update(bytes).digest('hex');
  expect(await importSkin('Test Skin.wsz', bytes)).toMatchObject({ ok: true });
  await expect.poll(() => setting('appearance.classicSkin')).toBe(skinId);
  expect(await setting('appearance.skin')).toBe('classic');
  expect(readdirSync(join(userData, 'skins'))).toEqual([`${skinId}.wsz`]);
  expect(readFileSync(join(userData, 'skins', `${skinId}.wsz`))).toEqual(bytes);
  await expect(ui.getByText('Imported the classic skin “Test Skin”.')).toBeVisible();

  // The original is never read again.
  rmSync(join(skins, 'Test Skin.wsz'));
  await expect(barSkin()).toHaveAttribute('data-skin', 'classic');
  await expect(barSkin()).toHaveAttribute('data-state', 'idle', { timeout: 15_000 });
});

test('the skin frame is its own origin and process, without window.nusic, and cannot reach the network', async () => {
  // A frame held by the test, alone: the bar shows the cover meanwhile.
  await set('appearance.skin', 'cover');
  await expect(barSkin()).toHaveCount(0);
  await ui.evaluate(
    ({ src, sandbox }) => {
      const f = document.createElement('iframe');
      f.id = 'probe';
      f.src = src;
      f.setAttribute('sandbox', sandbox);
      document.body.append(f);
    },
    { src: SKIN_FRAME.src(skinId), sandbox: SKIN_FRAME.sandbox },
  );
  const frame = await frameOf(ui.locator('#probe'));
  await expect.poll(() => webamp(frame).then((s) => s.status)).toBe('STOPPED');

  // A different origin: neither side can reach into the other.
  expect(await frame.evaluate(() => location.origin)).toBe(SKIN_ORIGIN);
  expect(SKIN_ORIGIN).not.toBe(APP_ORIGIN);
  expect(SKIN_ORIGIN).not.toBe(VIZ_ORIGIN);
  expect(
    await ui.evaluate(
      () => (document.getElementById('probe') as HTMLIFrameElement).contentDocument === null,
    ),
  ).toBe(true);
  // Its own renderer process (site isolation).
  const pids = await app.evaluate(({ BrowserWindow }, origin) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/renderer/'),
    );
    const f = win?.webContents.mainFrame.framesInSubtree.find((x) => x.origin === origin);
    return { ui: win?.webContents.getOSProcessId(), skin: f?.osProcessId };
  }, SKIN_ORIGIN);
  expect(pids.skin).toBeGreaterThan(0);
  expect(pids.skin).not.toBe(pids.ui);

  // No preload, and the UI's bridge is out of reach.
  expect(
    await frame.evaluate(() => {
      const reach = (get: () => unknown): string => {
        try {
          get();
          return 'reached';
        } catch {
          return 'blocked';
        }
      };
      return {
        own: 'nusic' in window,
        parents: reach(() => (parent as unknown as { nusic: unknown }).nusic),
        doc: reach(() => parent.document.title),
      };
    }),
  ).toEqual({ own: false, parents: 'blocked', doc: 'blocked' });
  // No 'unsafe-eval'. DevTools lets its own evaluations eval, so the try runs in a later task.
  expect(
    await frame.evaluate(
      () =>
        new Promise((done) =>
          setTimeout(() => {
            try {
              // eslint-disable-next-line no-new-func, @typescript-eslint/no-implied-eval -- the CSP must refuse it
              new Function('return 1');
              done('reached');
            } catch {
              done('blocked');
            }
          }),
        ),
    ),
  ).toBe('blocked');

  // Webamp's <style> tags are refused by the CSP; their rules arrive through the CSSOM, and the
  // main window wears the skin's bitmap.
  const styled = await frame.evaluate(() => ({
    tags: document.querySelectorAll('style').length,
    adopted: document.adoptedStyleSheets.length,
    main: getComputedStyle(document.getElementById('main-window') as Element).backgroundImage,
  }));
  expect(styled.adopted).toBe(styled.tags);
  expect(styled.tags).toBeGreaterThan(0);
  expect(styled.main).toMatch(/^url\("(blob|data):/);

  // Its own skin file it can fetch; the Milkdrop origin, the media scheme and the network not.
  expect(
    await frame.evaluate(
      async ([id, viz]) => {
        const status = (url: string): Promise<number | string> =>
          fetch(url).then(
            (r) => r.status,
            () => 'blocked',
          );
        return [await status(`/skins/${id}.wsz`), await status(`${viz}/`)];
      },
      [skinId, VIZ_ORIGIN] as const,
    ),
  ).toEqual([200, 'blocked']);
  const errors = await probeNetwork(frame, target, udpPort);
  expect(errors.failed).toEqual(expect.arrayContaining(['fetch', 'media fetch', 'import']));
  expect(errors.violations).toBeGreaterThanOrEqual(8);
  expect(errors.popup).toBe(true);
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
  await set('appearance.skin', 'classic');
  await expect(barSkin()).toHaveAttribute('data-skin', 'classic');
});

test('in Stage view its buttons and sliders are Nusic’s transport', async () => {
  const [first, second] = songs;
  await dispatch('queue.playContext', {
    source: { kind: 'view', name: 'songs' },
    trackIds: songs,
    index: 0,
  });
  await expect.poll(async () => (await deck()).trackId).toBe(first);
  await dispatch('playback.pause');
  await expect(barSkin()).toHaveAttribute('data-state', 'paused');
  await dispatch('view.toggleStage');
  await expect(stageSkin()).toHaveAttribute('data-state', 'paused', { timeout: 15_000 });
  const frame = await frameOf(stageSkin().locator('iframe'));
  await expect.poll(() => webamp(frame).then((s) => s.status)).toBe('PAUSED');
  const skin = stageFrame();

  await skin.locator('#play').click();
  await expect.poll(async () => (await deck()).paused).toBe(false);
  await expect.poll(() => webamp(frame).then((s) => s.status)).toBe('PLAYING');
  await skin.locator('#pause').click();
  await expect.poll(async () => (await deck()).paused).toBe(true);
  await expect.poll(() => webamp(frame).then((s) => s.status)).toBe('PAUSED');

  // The position slider seeks; the volume slider sets Nusic's volume.
  const duration = (await deck()).duration;
  await skin.locator('#position').click();
  await expect.poll(async () => (await deck()).currentTime).toBeGreaterThan(duration * 0.3);
  expect((await deck()).currentTime).toBeLessThan(duration * 0.7);
  await dispatch('player.volume', { to: 1 });
  await expect.poll(() => webamp(frame).then((s) => s.volume)).toBe(100);
  await skin.locator('#volume input').click();
  await expect.poll(async () => (await deck()).volume).toBeLessThan(0.7);
  expect((await deck()).volume).toBeGreaterThan(0.3);
  await expect.poll(() => webamp(frame).then((s) => s.volume)).toBeLessThan(70);
  // A drag works though focus goes back to the UI when it starts.
  const slider = await skin.locator('#volume input').boundingBox();
  if (!slider) throw new Error('no volume slider');
  const y = slider.y + slider.height / 2;
  await ui.mouse.move(slider.x + slider.width * 0.5, y);
  await ui.mouse.down();
  for (const f of [0.6, 0.75, 0.9, 0.98]) await ui.mouse.move(slider.x + slider.width * f, y);
  await ui.mouse.up();
  await expect.poll(async () => (await deck()).volume).toBeGreaterThan(0.85);

  // Stop: paused at the start. Next and previous: the queue's.
  await skin.locator('#stop').click();
  await expect.poll(async () => (await deck()).currentTime).toBeLessThan(1);
  await skin.locator('#next').click();
  await expect.poll(async () => (await deck()).trackId).toBe(second);
  await skin.locator('#previous').click();
  await expect.poll(async () => (await deck()).trackId).toBe(first);
});

test('a click in the skin leaves Nusic’s keys working', async () => {
  // Webamp's window changes at every marquee step; focus stays in the UI.
  const focused = (): Promise<string> => ui.evaluate(() => document.activeElement?.tagName ?? '');
  await ui.waitForTimeout(1000);
  expect(await focused()).not.toBe('IFRAME');
  await stageFrame().locator('#title-bar').click();
  await expect.poll(focused).not.toBe('IFRAME');
  await ui.keyboard.press('Escape');
  await expect(stageSkin()).toHaveCount(0);
  await dispatch('view.toggleStage');
  await expect(stageSkin()).toHaveAttribute('data-state', /paused|playing/, { timeout: 15_000 });
});

test('each side hears only the other, and only what parses; the bar’s skin is a picture', async () => {
  const frame = await frameOf(stageSkin().locator('iframe'));
  await dispatch('playback.pause');
  await expect.poll(async () => (await deck()).paused).toBe(true);
  // Malformed from the frame, and well-formed from anyone else: ignored.
  await frame.evaluate(() => {
    parent.postMessage({ type: 'play', extra: 1 }, '*');
    parent.postMessage({ type: 'seek', to: -5 }, '*');
  });
  await ui.evaluate(() => {
    window.postMessage({ type: 'play' }, '*');
  });
  const bar = await frameOf(barSkin().locator('iframe'));
  await bar.evaluate(() => {
    parent.postMessage({ type: 'play' }, '*');
  });
  await ui.waitForTimeout(1000);
  expect((await deck()).paused).toBe(true);
  // The bar's skin doesn't take the pointer.
  expect(
    await barSkin()
      .locator('iframe')
      .evaluate((el) => getComputedStyle(el).pointerEvents),
  ).toBe('none');
  // The UI's malformed state is ignored by the frame: its volume stays.
  const before = (await webamp(frame)).volume;
  await ui.evaluate((origin) => {
    const f = document.querySelector<HTMLIFrameElement>('[data-ui="stage-art"] iframe');
    f?.contentWindow?.postMessage(
      { type: 'state', track: null, playing: true, position: 0, volume: 7, still: false },
      origin,
    );
  }, SKIN_ORIGIN);
  await ui.waitForTimeout(500);
  expect((await webamp(frame)).volume).toBe(before);
  // The same channel, well formed: heard.
  await frame.evaluate(() => {
    parent.postMessage({ type: 'play' }, '*');
  });
  await expect.poll(async () => (await deck()).paused).toBe(false);

  // What Webamp would do on its own stays undone: the wheel over it (its volume jumps by the raw
  // delta, louder scrolling down) and its × (a stop on the way out).
  const volume = (await deck()).volume;
  const box = await stageSkin().locator('iframe').boundingBox();
  if (!box) throw new Error('no skin');
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await ui.mouse.wheel(0, 100);
  await ui.mouse.wheel(0, -100);
  await stageFrame().locator('#close').click();
  await ui.waitForTimeout(1000);
  expect((await deck()).volume).toBe(volume);
  expect((await deck()).paused).toBe(false);
});

test('its visualizer stays off; reduced motion and the covered bar hold it still', async () => {
  const frame = await frameOf(stageSkin().locator('iframe'));
  const bar = await frameOf(barSkin().locator('iframe'));
  expect((await webamp(frame)).visualizer).toBe(2);
  await stageFrame().locator('#visualizer').click();
  await ui.waitForTimeout(300);
  expect((await webamp(frame)).visualizer).toBe(2);

  const still = (f: Frame): Promise<boolean> =>
    f.evaluate(() => document.documentElement.hasAttribute('data-still'));
  const marquee = (f: Frame): Promise<number> => webamp(f).then((s) => s.marqueeStep);
  // Full motion: the song's title scrolls. Under Stage, the bar's holds still.
  expect(await still(frame)).toBe(false);
  const from = await marquee(frame);
  await expect.poll(() => marquee(frame)).toBeGreaterThan(from);
  expect(await still(bar)).toBe(true);
  const held = await marquee(bar);
  await ui.waitForTimeout(800);
  expect(await marquee(bar)).toBe(held);

  await set('appearance.motion', 'reduced');
  await expect.poll(() => still(frame)).toBe(true);
  const at = await marquee(frame);
  await ui.waitForTimeout(800);
  expect(await marquee(frame)).toBe(at);
  expect(
    await frame.evaluate(
      () => document.getAnimations().filter((a) => a.playState === 'running').length,
    ),
  ).toBe(0);
  await set('appearance.motion', 'full');
  await expect.poll(() => still(frame)).toBe(false);
});

/** Mean relative luminance (0–1) of the rect and of its four quarters, from the screen. */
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

/** The most flashes in any one second of samples taken `ms` apart (skins.spec.ts's measure). */
function flashesPerSecond(series: readonly number[], at: readonly number[]): number {
  const changes: number[] = [];
  let extreme = series[0] ?? 0;
  let dir = 0;
  series.forEach((v, i) => {
    const up = v - extreme >= 0.1;
    const down = extreme - v >= 0.1;
    if ((up && dir !== 1) || (down && dir !== -1)) {
      changes.push(at[i] ?? 0);
      dir = up ? 1 : -1;
      extreme = v;
    } else if ((dir === 1 && v > extreme) || (dir === -1 && v < extreme)) extreme = v;
  });
  let most = 0;
  changes.forEach((start, k) => {
    const within = changes.slice(k).filter((t) => t < start + 1000).length;
    most = Math.max(most, Math.floor(within / 2));
  });
  return most;
}

test('no part of the playing skin flashes faster than 3 Hz', async () => {
  test.setTimeout(120_000);
  expect(
    flashesPerSecond(
      [0, 0.5, 0, 0.5, 0, 0.5, 0, 0.5, 0],
      [0, 125, 250, 375, 500, 625, 750, 875, 1000],
    ),
  ).toBe(4);
  await expect(stageSkin()).toHaveAttribute('data-state', 'playing');
  const box = await stageSkin().locator('iframe').boundingBox();
  if (!box) throw new Error('no skin');
  const rect = {
    x: Math.round(box.x),
    y: Math.round(box.y),
    width: Math.round(box.width),
    height: Math.round(box.height),
  };
  // Three seconds at 30 fps on the frame's fixed clock (ADR-553), however slowly the machine
  // captures: the title scrolling and the time counting, a capture after each step.
  const frame = await frameOf(stageSkin().locator('iframe'));
  await frame.evaluate(() => {
    window.nusicSkinFrameDebug.fix();
  });
  const fps = 30;
  const at = Array.from({ length: fps * 3 }, (_, f) => (f * 1000) / fps);
  const record = async (): Promise<number[][]> => {
    const frames: number[][] = [];
    for (let f = 0; f < at.length; f++) {
      await frame.evaluate(async (ms) => {
        window.nusicSkinFrameDebug.step(ms);
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      }, 1000 / fps);
      frames.push(await luminance(rect));
    }
    return frames;
  };
  const flashes = (frames: number[][]): number[] =>
    [0, 1, 2, 3, 4].map((region) =>
      flashesPerSecond(
        frames.map((l) => l[region] ?? 0),
        at,
      ),
    );
  const from = (await webamp(frame)).marqueeStep;
  const playing = await record();
  // Webamp's 220 ms marquee ran on the clock: 13 steps in the 3 s.
  expect((await webamp(frame)).marqueeStep - from).toBe(13);
  flashes(playing).forEach((n, region) => {
    expect(n, `region ${String(region)}`).toBeLessThanOrEqual(3);
  });
  // The measure catches what is too fast: the whole skin turning black and white 5 times a
  // second, on the same clock, fails it.
  await frame.evaluate(() => {
    const strobe = document.createElement('div');
    strobe.id = 'strobe';
    Object.assign(strobe.style, {
      position: 'fixed',
      inset: '0',
      zIndex: '99',
      background: '#fff',
    });
    document.body.append(strobe);
    setInterval(() => {
      strobe.style.background = strobe.style.background === 'black' ? '#fff' : 'black';
    }, 100);
  });
  expect(Math.max(...flashes(await record()))).toBeGreaterThan(3);
  await dispatch('view.closeStage');
});

test('a skin that doesn’t draw, or isn’t there, shows the cover', async () => {
  // A zip with main.bmp that isn't a bitmap passes import; Webamp can't draw it.
  const broken = makeZip([{ name: 'main.bmp', data: 'not a bitmap' }]);
  expect(await importSkin('broken.wsz', broken)).toMatchObject({ ok: true });
  await expect(ui.locator('[data-ui="now-playing-art"] > [data-ui="art"]')).toBeVisible({
    timeout: 15_000,
  });
  expect(readdirSync(join(userData, 'skins'))).toHaveLength(1);
  // An ID with no file.
  await set('appearance.classicSkin', 'f'.repeat(64));
  await expect(ui.locator('[data-ui="now-playing-art"] > [data-ui="art"]')).toBeVisible({
    timeout: 15_000,
  });
});
