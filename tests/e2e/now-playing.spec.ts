// Milestone 1.5 (phase-1-library-playback.md): the now-playing bar (art, links, hover time,
// remaining time, live region) and OS media controls through MediaSession (ADR-007): metadata,
// data: artwork, position from the library, the session anchor, and actions that main
// dispatches with origin `mpris` (Linux) or `smtc` (Windows, macOS).
import { execFile } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { id3v24 } from '../../scripts/lib/id3';
import { APP_NAME } from '../../src/shared/constants';
import type { TrackSummary } from '../../src/shared/player';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

/** What the init script records of the engine's MediaSession calls. */
interface Recorded {
  handlers: Map<string, (details: object) => void>;
  positions: (MediaPositionState | null)[];
}
type WithRecorded = Window & { recorded: Recorded };

/** The 180 s CBR seek fixture without its tags, so each copy gets its own. */
function mpegBody(): Buffer {
  const b = readFileSync(join(fixtureDir, 'seek-cbr.mp3'));
  const start =
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0;
  return b.subarray(start);
}

const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-np-'));
let app: ElectronApplication;
let ui: Page;
let engine: Page;
let one: TrackSummary;
let two: TrackSummary;

const engineState = () => engine.evaluate(() => window.nusicEngineDebug.state());
const session = () =>
  engine.evaluate(() => {
    const m = navigator.mediaSession.metadata;
    return {
      state: navigator.mediaSession.playbackState,
      title: m?.title,
      artist: m?.artist,
      album: m?.album,
      art: m?.artwork.map((a) => a.src),
    };
  });
const act = (action: string, details: object = {}) =>
  engine.evaluate(
    ([a, d]) => {
      const h = (window as unknown as WithRecorded).recorded.handlers.get(a);
      if (!h) throw new Error(`no ${a} handler`);
      h({ action: a, ...d });
    },
    [action, details] as const,
  );

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-np-lib-')), 'Night Drive');
  mkdirSync(root, { recursive: true });
  const cover = { mime: 'image/png', data: readFileSync(join(fixtureDir, 'cover.png')) };
  const body = mpegBody();
  for (const [n, title, artist] of [
    ['1', 'First Light', 'Ann'],
    ['2', 'Second Wind', 'Ann; Bo'],
  ] as const) {
    const tags = id3v24({
      title,
      artist,
      album: 'Night Drive',
      albumArtist: 'Ann',
      track: n,
      cover,
    });
    writeFileSync(join(root, `0${n}.mp3`), Buffer.concat([tags, body]));
  }

  app = await launch({ userData });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  // Record the handlers and position states the engine registers with MediaSession; the page
  // offers no way to read them back. Reload so the engine starts with the recorder in place.
  await engine.addInitScript(() => {
    const ms = navigator.mediaSession;
    const recorded: Recorded = { handlers: new Map(), positions: [] };
    (window as unknown as WithRecorded).recorded = recorded;
    const setHandler = ms.setActionHandler.bind(ms);
    ms.setActionHandler = (action, handler) => {
      if (handler) recorded.handlers.set(action, handler as (d: object) => void);
      setHandler(action, handler);
    };
    const setPosition = ms.setPositionState.bind(ms);
    ms.setPositionState = (s) => {
      recorded.positions.push(s ?? null);
      setPosition(s);
    };
  });
  await engine.reload();

  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, root);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  // Both tracks scanned and their shared cover has thumbnails.
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.trackSummaries({ ids: [1, 2] }));
        return r.ok ? r.value.tracks.filter((t) => t.art !== null).length : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(2);
  const r = await ui.evaluate(() => window.nusic.library.trackSummaries({ ids: [1, 2] }));
  if (!r.ok) throw new Error(r.error.code);
  const byTitle = (title: string): TrackSummary => {
    const found = r.value.tracks.find((t) => t.title === title);
    if (!found) throw new Error(`no ${title}`);
    return found;
  };
  one = byTitle('First Light');
  two = byTitle('Second Wind');
});

test.afterAll(async () => {
  await app.close();
});

test('the now-playing bar shows art, links, hover time and remaining time, and announces tracks', async () => {
  const bar = ui.locator('[data-ui="now-playing"]');
  const announcer = bar.locator('[data-ui="now-playing-announcer"]');
  await expect(announcer).toHaveAttribute('aria-live', 'polite');
  await expect(announcer).toHaveText('');

  await ui.evaluate(
    (ids) =>
      window.nusic.commands.dispatch({
        id: 'queue.playContext',
        args: { source: { kind: 'album', name: 'Night Drive' }, trackIds: ids, index: 0 },
        origin: 'menu',
      }),
    [one.id, two.id],
  );
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await expect(announcer).toHaveText('Now playing: First Light by Ann');

  // Art: the 256 px thumbnail of the track's cover.
  const art = bar.locator('[data-ui="now-playing-art"] [data-ui="art"]');
  await expect(art).toHaveAttribute('data-state', 'ready');
  await expect(art).toHaveAttribute('src', `nusic-media://art/${one.art ?? ''}/256`);
  await expect.poll(() => art.evaluate((i: HTMLImageElement) => i.naturalWidth)).toBeGreaterThan(0);

  // Title → album, each artist → their page (1.3's routes).
  const title = bar.locator('[data-ui="now-playing-title"] a');
  await expect(title).toHaveText('First Light');
  await expect(title).toHaveAttribute('href', `#/album/${String(one.albumId)}`);
  const artists = bar.locator('[data-ui="now-playing-artist"] a');
  await expect(artists).toHaveText(['Ann']);
  await expect(artists).toHaveAttribute('href', `#/artist/${String(one.artists[0]?.id)}`);

  // The time under the pointer: halfway along a 3:00 track.
  const seek = bar.locator('[data-ui="now-playing-seek"]');
  const box = await seek.boundingBox();
  if (!box) throw new Error('no seek bar');
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await expect(bar.locator('[data-ui="now-playing-hover-time"]')).toHaveText('1:30');
  await ui.mouse.move(box.x + box.width / 4, box.y + box.height / 2);
  await expect(bar.locator('[data-ui="now-playing-hover-time"]')).toHaveText('0:45');
  await ui.mouse.move(box.x + box.width / 2, box.y - 60);
  await expect(bar.locator('[data-ui="now-playing-hover-time"]')).toHaveCount(0);
  // Screen readers hear the position in seconds, not a bare number.
  await expect(bar.getByRole('slider', { name: 'Position' })).toHaveAttribute(
    'aria-valuetext',
    /^\d+ seconds?$/,
  );

  // Length ↔ remaining time, saved as a setting.
  const duration = bar.locator('[data-ui="now-playing-duration"]');
  await expect(duration).toHaveText('3:00');
  await expect(duration).toHaveAttribute('data-state', 'total');
  // Its name starts with the visible time (WCAG 2.5.3).
  await expect(duration).toHaveAccessibleName('3:00, show time remaining');
  await duration.click();
  await expect(duration).toHaveAttribute('data-state', 'remaining');
  await expect(duration).toHaveAttribute('aria-pressed', 'true');
  await expect(duration).toHaveText(/^−2:5\d$/);
  const saved = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(saved.ok && saved.value['layout.showRemainingTime']).toBe(true);
  await duration.click();
  await expect(duration).toHaveText('3:00');

  // Lyrics arrive in 4.7 (ADR-070): the toggle is there, disabled.
  await expect(
    bar.getByRole('button', { name: 'Lyrics (arrive with lyrics support)' }),
  ).toBeDisabled();

  // Pausing and resuming the same track leaves the live region alone; the next track is announced.
  const changes = await announcer.evaluateHandle((el) => {
    const seen = { n: 0 };
    new MutationObserver((m) => (seen.n += m.length)).observe(el, {
      childList: true,
      characterData: true,
      subtree: true,
    });
    return seen;
  });
  for (const id of ['playback.pause', 'playback.play'] as const) {
    await ui.evaluate(
      (c) => window.nusic.commands.dispatch({ id: c, args: {}, origin: 'menu' }),
      id,
    );
    await expect(bar).toHaveAttribute('data-state', id === 'playback.pause' ? 'paused' : 'playing');
  }
  await ui.waitForTimeout(300);
  expect(await changes.evaluate((c) => c.n)).toBe(0);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'queue.next', args: {}, origin: 'menu' }),
  );
  await expect(announcer).toHaveText('Now playing: Second Wind by Ann, Bo');
  await expect(bar.locator('[data-ui="now-playing-artist"] a')).toHaveText(['Ann', 'Bo']);
  await expect(bar.locator('[data-ui="now-playing-artist"]')).toHaveText('Ann, Bo');
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'queue.previous', args: {}, origin: 'menu' }),
  );
  await expect(announcer).toHaveText('Now playing: First Light by Ann');
});

test('MediaSession shows metadata, data: artwork and the library duration, and reports actions', async () => {
  // Shells show the page title until the first metadata.
  expect(await engine.title()).toBe(APP_NAME);
  // Never disabled: either feature switch removes MPRIS and SMTC (ADR-007).
  const disabled = await app.evaluate(({ app: a }) =>
    a.commandLine.getSwitchValue('disable-features'),
  );
  expect(disabled).not.toMatch(/MediaSessionService|HardwareMediaKeyHandling/);

  await expect.poll(session).toEqual({
    state: 'playing',
    title: 'First Light',
    artist: 'Ann',
    album: 'Night Drive',
    // Chromium ignores blob: and custom-scheme artwork: the 256 px thumbnail, inline.
    art: [
      `data:image/webp;base64,${readFileSync(join(userData, 'covers', `${one.art ?? ''}.256.webp`)).toString('base64')}`,
    ],
  });
  const lastPosition = () =>
    engine.evaluate(() => (window as unknown as WithRecorded).recorded.positions.at(-1));
  // The library's frame-counted duration, not the element's (ADR-018).
  expect(await lastPosition()).toMatchObject({
    duration: (one.durationMs ?? 0) / 1000,
    playbackRate: 1,
  });
  // The anchor plays with the transport: unmuted, looping silence from a blob: URL.
  expect((await engineState()).anchor).toMatchObject({ paused: false, muted: false, loop: true });
  expect((await engineState()).anchor.src).toMatch(/^blob:nusic-app:\/\/nusic\//);

  await act('pause');
  await expect.poll(async () => (await engineState()).paused).toBe(true);
  await expect.poll(async () => (await session()).state).toBe('paused');
  expect((await engineState()).anchor.paused).toBe(true);

  await act('seekto', { seekTime: 60 });
  await expect.poll(async () => (await engineState()).currentTime).toBeCloseTo(60, 1);
  await expect.poll(async () => (await lastPosition())?.position).toBeCloseTo(60, 1);
  await act('seekforward');
  await expect.poll(async () => (await engineState()).currentTime).toBeCloseTo(65, 1);
  await act('seekbackward');
  await act('seekbackward');
  await expect.poll(async () => (await engineState()).currentTime).toBeCloseTo(55, 1);

  await act('play');
  await expect.poll(async () => (await engineState()).paused).toBe(false);
  await expect.poll(async () => (await engineState()).anchor.paused).toBe(false);
  await expect.poll(async () => (await session()).state).toBe('playing');

  await act('nexttrack');
  await expect.poll(async () => (await engineState()).trackId).toBe(two.id);
  await expect.poll(async () => (await session()).title).toBe('Second Wind');
  expect((await session()).artist).toBe('Ann, Bo');
  await act('previoustrack');
  await expect.poll(async () => (await engineState()).trackId).toBe(one.id);

  await act('stop');
  await expect.poll(engineState).toMatchObject({ trackId: one.id, paused: true, currentTime: 0 });
  await expect.poll(async () => (await engineState()).anchor.paused).toBe(true);

  // Main dispatched each one as the platform's OS origin.
  const origin = process.platform === 'linux' ? 'mpris' : 'smtc';
  const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
  for (const [action, command] of [
    ['pause', 'playback.pause'],
    ['seekto', 'player.seek'],
    ['seekforward', 'player.seek'],
    ['seekbackward', 'player.seek'],
    ['play', 'playback.play'],
    ['nexttrack', 'queue.next'],
    ['previoustrack', 'queue.previous'],
    ['stop', 'playback.stop'],
  ])
    expect(log).toContain(`[main] os media action ${action} ${command} ${origin}`);
});

// `[local]` (phase-1 exit criteria): over the real session bus, during buffer-only playback,
// MPRIS Pause leaves the session Paused with its metadata and art, and MPRIS Play resumes.
// Opt-in, Linux with busctl and a D-Bus session:
//   NUSIC_LOCAL_MPRIS=1 npx playwright test now-playing -g MPRIS
// NUSIC_MPRIS_PAUSE_MS sets how long it stays paused (default 10 s). NUSIC_MPRIS_CONTROL=1 also
// mutes the session anchor and expects the session to be lost instead, which shows the anchor is
// what holds it.
//
// Buffer-only playback arrives with 4.1, so it is emulated. The engine is reloaded with its deck
// element muted from creation (Chromium leaves muted players out of the session, spike S1), and a
// −60 dBFS AudioBufferSourceNode plays in the engine's context, stopped and restarted with the
// transport as a BufferDeck would be. That leaves the anchor as the only element in the session.
test('MPRIS: during buffer-only playback, Pause then Play over D-Bus resumes [local]', async () => {
  test.skip(
    process.platform !== 'linux' || !process.env.NUSIC_LOCAL_MPRIS,
    'set NUSIC_LOCAL_MPRIS=1 on Linux with a D-Bus session',
  );
  const control = process.env.NUSIC_MPRIS_CONTROL === '1';
  const pauseMs = Number(process.env.NUSIC_MPRIS_PAUSE_MS ?? 10_000);
  test.setTimeout(pauseMs + 60_000);
  const run = promisify(execFile);
  const busctl = async (...args: string[]): Promise<unknown> => {
    const { stdout } = await run('busctl', ['--user', '--json=short', ...args]);
    return stdout.trim() === '' ? null : (JSON.parse(stdout) as { data: unknown[] }).data[0];
  };
  /** busctl's typed variants, as plain values. */
  const plain = (v: unknown): unknown => {
    if (Array.isArray(v)) return v.map(plain);
    if (v && typeof v === 'object') {
      if ('type' in v && 'data' in v) return plain(v.data);
      return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
    }
    return v;
  };
  // Only ever call the MPRIS name owned by this app's process: other Electron apps (and other
  // Nusic runs) use the same chromium.instance<pid> pattern.
  const pid = app.process().pid;
  const dbus = ['org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus'];
  const ownName = async (): Promise<string | undefined> => {
    const names = (await busctl('call', ...dbus, 'ListNames')) as string[];
    for (const n of names.filter((x) => x.startsWith('org.mpris.MediaPlayer2.'))) {
      if ((await busctl('call', ...dbus, 'GetConnectionUnixProcessID', 's', n)) === pid) return n;
    }
    return undefined;
  };
  const MP = '/org/mpris/MediaPlayer2';
  const PLAYER = 'org.mpris.MediaPlayer2.Player';
  const player = async (name: string) => {
    let status: { status: string; title?: unknown; artist?: unknown; art?: string | null };
    try {
      const all = plain(
        await busctl('call', name, MP, 'org.freedesktop.DBus.Properties', 'GetAll', 's', PLAYER),
      ) as { PlaybackStatus: string; Metadata: Record<string, unknown> };
      const m = all.Metadata;
      status = {
        status: all.PlaybackStatus,
        title: m['xesam:title'],
        artist: m['xesam:artist'],
        art: typeof m['mpris:artUrl'] === 'string' ? m['mpris:artUrl'].slice(0, 8) : null,
      };
    } catch {
      status = { status: 'gone' };
    }
    console.log(`MPRIS ${new Date().toISOString()} ${JSON.stringify(status)}`);
    return status;
  };
  const call = (name: string, method: string) =>
    run('busctl', ['--user', 'call', name, MP, PLAYER, method]).catch(() => undefined);
  const buffer = (on: boolean) =>
    engine.evaluate((start) => {
      const w = window as unknown as { emulatedBuffer: AudioBufferSourceNode | undefined };
      w.emulatedBuffer?.stop();
      w.emulatedBuffer = undefined;
      if (!start) return;
      const ctx = window.nusicEngineDebug.tap().context;
      const b = ctx.createBuffer(1, ctx.sampleRate * 2, ctx.sampleRate);
      const d = b.getChannelData(0);
      for (let i = 0; i < d.length; i++)
        d[i] = 0.001 * Math.sin((i * 2 * Math.PI * 440) / ctx.sampleRate);
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.loop = true;
      src.connect(ctx.destination);
      src.start();
      w.emulatedBuffer = src;
    }, on);

  // The deck element is the engine's first <audio>, the anchor its second (deck.ts, main.ts).
  await engine.addInitScript((muteAnchor) => {
    const Original = window.Audio;
    let made = 0;
    window.Audio = function (src?: string) {
      const a = new Original(src);
      if (made === 0 || muteAnchor) a.muted = true;
      made += 1;
      return a;
    } as unknown as typeof Audio;
  }, control);
  await engine.reload();
  await expect
    .poll(() =>
      engine.evaluate(() => ({
        deck: (window.nusicEngineDebug.tap() as MediaElementAudioSourceNode).mediaElement.muted,
        anchor: window.nusicEngineDebug.state().anchor.muted,
      })),
    )
    .toEqual({ deck: true, anchor: control });

  await ui.evaluate(
    (id) =>
      window.nusic.commands.dispatch({
        id: 'playback.playTrack',
        args: { trackId: id },
        origin: 'menu',
      }),
    one.id,
  );
  await expect.poll(async () => (await engineState()).paused).toBe(false);
  await buffer(true);
  await expect.poll(ownName, { timeout: 10_000 }).toBeDefined();
  const name = (await ownName()) ?? '';
  console.log(`own MPRIS name ${name} (pid ${String(pid)})${control ? ' CONTROL' : ''}`);
  const meta = { title: 'First Light', artist: ['Ann'], art: 'file:///' };
  await expect.poll(() => player(name)).toEqual({ status: 'Playing', ...meta });

  await call(name, 'Pause');
  await expect.poll(async () => (await engineState()).paused).toBe(true);
  await buffer(false);
  await new Promise((r) => setTimeout(r, pauseMs));
  const paused = await player(name);
  if (control) {
    // Without the anchor the session is lost, and Play reaches nothing (spike S1).
    expect(paused).not.toEqual({ status: 'Paused', ...meta });
    await call(name, 'Play');
    await new Promise((r) => setTimeout(r, 2_000));
    expect((await engineState()).paused).toBe(true);
    return;
  }
  expect(paused).toEqual({ status: 'Paused', ...meta });

  await call(name, 'Play');
  await expect.poll(async () => (await engineState()).paused).toBe(false);
  await buffer(true);
  await expect.poll(() => player(name)).toEqual({ status: 'Playing', ...meta });
  await call(name, 'Pause');
  await expect.poll(async () => (await engineState()).paused).toBe(true);
  await buffer(false);
  const log = readFileSync(join(userData, 'logs', 'main.log'), 'utf8');
  expect(log).toContain('[main] os media action pause playback.pause mpris');
  expect(log).toContain('[main] os media action play playback.play mpris');
});
