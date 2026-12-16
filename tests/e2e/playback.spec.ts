// Engine v1 and queue (phase-1 §1.4): transport, queue, Up Next, seek accuracy, crash recovery.
import { mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import type { CommandArgs, CommandId } from '../../src/shared/commands';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

const files = readdirSync(fixtureDir)
  .filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f))
  .sort();
/** nusic-media://track/<id> serves the id-th fixture (src/main/dev-fixtures.ts). */
const id = (file: string): number => {
  const i = files.indexOf(file);
  if (i < 0) throw new Error(`missing fixture ${file}`);
  return i + 1;
};

async function run<Id extends CommandId>(ui: Page, cmd: Id, args: CommandArgs<Id>): Promise<void> {
  const r = await ui.evaluate(
    ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'palette' }),
    [cmd, args] as const,
  );
  expect(r).toEqual({ ok: true, value: {} });
}

const engineState = (engine: Page) => engine.evaluate(() => window.nusicEngineDebug.state());

async function start(
  userData?: string,
  args: string[] = [],
): Promise<{ app: ElectronApplication; ui: Page; engine: Page }> {
  const app = await launch({
    env: { NUSIC_FIXTURE_DIR: fixtureDir },
    args,
    ...(userData ? { userData } : {}),
  });
  return { app, ui: await uiWindow(app), engine: await engineWindow(app) };
}

/** Seeds library rows so track summaries resolve (the scanner fills these from 1.1). */
async function seedTracks(
  app: ElectronApplication,
  rows: [number, string, string][],
): Promise<void> {
  await app.evaluate(({ app: electronApp }, data) => {
    // Main is an ES module, so reach better-sqlite3 through createRequire.
    const mod = process.getBuiltinModule('node:module');
    const path = process.getBuiltinModule('node:path');
    const req = mod.createRequire(path.join(electronApp.getAppPath(), 'package.json'));
    type Db = {
      exec(sql: string): void;
      prepare(sql: string): { run(...a: unknown[]): void };
      close(): void;
    };
    const Database = req('better-sqlite3') as new (file: string) => Db;
    const db = new Database(path.join(electronApp.getPath('userData'), 'library.sqlite'));
    db.exec(`INSERT OR IGNORE INTO library_roots (id, path, mode) VALUES (1, '/e2e', 'watched')`);
    const track = db.prepare(
      `INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key) VALUES (?, 1, ?, 1, 1, ?, ?)`,
    );
    const artist = db.prepare(
      `INSERT INTO artists (id, name, name_norm, sort_key) VALUES (?, ?, ?, ?)`,
    );
    const link = db.prepare(
      `INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'primary', 0)`,
    );
    for (const [tid, title, name] of data) {
      track.run(tid, `${String(tid)}.wav`, title, title.toLowerCase());
      artist.run(tid, name, name.toLowerCase(), name.toLowerCase());
      link.run(tid, tid);
    }
    db.close();
  }, rows);
}

test('transport, queue and volume drive the engine and the now-playing bar', async () => {
  const { app, ui, engine } = await start();
  try {
    const tracks = [id('sine.wav'), id('sine.flac'), id('sine.ogg')];
    await seedTracks(app, [[tracks[0] ?? 0, 'Sine Wave', 'Oscillator']]);
    await run(ui, 'queue.playContext', {
      source: { kind: 'album', name: 'Test tones' },
      trackIds: tracks,
      index: 0,
    });
    await expect.poll(async () => (await engineState(engine)).paused).toBe(false);
    const bar = ui.locator('[data-ui="now-playing"]');
    await expect(bar).toHaveAttribute('data-state', 'playing');
    await expect(bar.locator('[data-ui="now-playing-title"]')).toHaveText('Sine Wave');
    await expect(bar.locator('[data-ui="now-playing-artist"]')).toHaveText('Oscillator');
    await expect(bar.locator('[data-ui="now-playing-duration"]')).toHaveText('0:03');
    await expect(bar.locator('[data-ui="now-playing-elapsed"]')).toHaveText('0:01', {
      timeout: 5_000,
    });

    await ui.getByRole('button', { name: 'Pause' }).click();
    await expect.poll(async () => (await engineState(engine)).paused).toBe(true);
    await expect(bar).toHaveAttribute('data-state', 'paused');

    await run(ui, 'queue.next', {});
    await expect.poll(async () => (await engineState(engine)).trackId).toBe(tracks[1]);
    // Unknown IDs render gracefully.
    await expect(bar.locator('[data-ui="now-playing-title"]')).toHaveText('Unknown track');
    // Previous within 3 s goes back.
    await run(ui, 'queue.previous', {});
    await expect.poll(async () => (await engineState(engine)).trackId).toBe(tracks[0]);

    // Volume: perceptual curve (gain = v³), mute, and the device cap.
    await run(ui, 'player.volume', { to: 0.5 });
    await expect.poll(async () => (await engineState(engine)).gain).toBeCloseTo(0.125, 2);
    await run(ui, 'player.toggleMute', {});
    await expect.poll(async () => (await engineState(engine)).gain).toBeCloseTo(0, 2);
    await run(ui, 'player.toggleMute', {});
    await ui.evaluate(() => window.nusic.settings.set({ id: 'device.volumeCap', value: 0.2 }));
    await expect.poll(async () => (await engineState(engine)).volume).toBeCloseTo(0.2, 5);
    await expect(ui.getByRole('slider', { name: 'Volume' })).toHaveValue('20');

    // The end of the last track stops on it, paused at 0.
    await run(ui, 'queue.next', {});
    await run(ui, 'queue.next', {});
    await expect.poll(async () => (await engineState(engine)).trackId).toBe(tracks[2]);
    await run(ui, 'player.seek', { to: 2.5 });
    await expect
      .poll(async () => engineState(engine), { timeout: 5_000 })
      .toMatchObject({ trackId: tracks[2], paused: true, currentTime: 0 });
  } finally {
    await app.close();
  }
});

test('a finished track advances to the next one in the queue', async () => {
  const { app, ui, engine } = await start();
  try {
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [id('tone-440.wav')],
      index: 0,
    });
    await run(ui, 'queue.add', { trackIds: [id('sine.wav')] });
    await expect.poll(async () => (await engineState(engine)).paused).toBe(false);
    await expect
      .poll(async () => (await engineState(engine)).trackId, { timeout: 8_000 })
      .toBe(id('sine.wav'));
    expect((await engineState(engine)).paused).toBe(false);
  } finally {
    await app.close();
  }
});

test('a file Chromium cannot decode is reported and skipped', async () => {
  // The hostile set has a playlist disguised as an MP3; sorted, it is track 1, title-00.mp3 is 2.
  const hostile = fixtureDir.replace(/audio$/, 'hostile');
  const app = await launch({ env: { NUSIC_FIXTURE_DIR: hostile } });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [1, 2],
      index: 0,
    });
    await expect(ui.locator('[data-ui="notices"]')).toContainText('couldn’t play a track');
    await expect.poll(async () => (await engineState(engine)).trackId).toBe(2);
  } finally {
    await app.close();
  }
});

test('repeat-all over missing tracks gives up after three and stays responsive', async () => {
  const { app, ui, engine } = await start();
  try {
    // Count what main sends the engine.
    await app.evaluate(({ webContents }) => {
      const g = globalThis as unknown as { loads: number };
      g.loads = 0;
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/engine/'));
      if (!wc) throw new Error('no engine');
      const send = wc.send.bind(wc);
      wc.send = (channel: string, ...args: unknown[]) => {
        if (args[0] === 'player.load') g.loads += 1;
        send(channel, ...args);
      };
    });
    const loads = () => app.evaluate(() => (globalThis as unknown as { loads: number }).loads);
    await run(ui, 'player.repeat', { mode: 'all' });
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [9001, 9002, 9003, 9004, 9005],
      index: 0,
    });
    await expect.poll(loads).toBe(3);
    await ui.waitForTimeout(1_500);
    expect(await loads()).toBe(3);
    expect((await engineState(engine)).trackId).toBe(9003);
    // One notice, however many failures.
    await expect(ui.locator('[data-ui="notices"] [role="status"]')).toHaveCount(1);
    const started = Date.now();
    expect((await ui.evaluate(() => window.nusic.player.snapshot({}))).ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  } finally {
    await app.close();
  }
});

test('Up Next lists the queue with its context, and removes and reorders entries', async () => {
  const { app, ui } = await start();
  try {
    const [a, b, c, d] = [id('sine.wav'), id('sine.flac'), id('sine.ogg'), id('sine.m4a')];
    await seedTracks(app, [
      [b, 'Bee', 'X'],
      [c, 'Sea', 'Y'],
      [d, 'Dee', 'Z'],
    ]);
    await run(ui, 'queue.playContext', {
      source: { kind: 'album', name: 'Letters' },
      trackIds: [a, b, c],
      index: 0,
    });
    await run(ui, 'playback.pause', {});
    await run(ui, 'queue.add', { trackIds: [d] });
    await run(ui, 'view.toggleQueue', {});
    const panel = ui.locator('[data-ui="right-panel"]');
    await expect(panel.locator('[data-ui="queue-context"]')).toHaveText('Playing from Letters');
    const manual = panel.getByRole('grid', { name: 'Next in queue' });
    const context = panel.getByRole('grid', { name: 'Next from Letters' });
    await expect(manual.getByRole('row')).toHaveText(['DeeZ']);
    await expect(context.getByRole('row')).toHaveText(['BeeX', 'SeaY']);

    // Delete removes the selection.
    await manual.getByRole('row', { name: 'Dee' }).click();
    await ui.keyboard.press('Delete');
    await expect(manual).toHaveCount(0);

    // Keyboard drag and drop: from the "Sea" row, ArrowRight reaches its drag button.
    await context.getByRole('row', { name: 'Sea' }).click();
    for (const key of ['ArrowRight', 'Enter', 'ArrowUp', 'ArrowUp', 'Enter'])
      await ui.keyboard.press(key);
    await expect(context.getByRole('row')).toHaveText(['SeaY', 'BeeX']);

    // The row button removes one entry; Clear empties Up Next.
    await context.getByRole('row', { name: 'Bee' }).hover();
    await context.getByRole('button', { name: 'Remove Bee from the queue' }).click();
    await expect(context.getByRole('row')).toHaveText(['SeaY']);
    await ui.getByRole('button', { name: 'Clear', exact: true }).click();
    await expect(context).toHaveCount(0);
    await expect(panel).toContainText('Nothing queued');
    const snap = await ui.evaluate(() => window.nusic.player.snapshot({}));
    expect(snap).toMatchObject({ ok: true, value: { current: a, upcomingTotal: 0 } });

    // A library view is named in the UI language; the disabled save button says why.
    await run(ui, 'queue.playContext', {
      source: { kind: 'view', name: 'recent' },
      trackIds: [a, b],
      index: 0,
    });
    await expect(panel.locator('[data-ui="queue-context"]')).toHaveText(
      'Playing from Recently added',
    );
    await expect(
      panel.getByRole('button', { name: 'Save as playlist (arrives with playlists)' }),
    ).toBeDisabled();
  } finally {
    await app.close();
  }
});

// Spike S3 sets the per-format criterion (ADR-018); until then: within 250 ms.
for (const file of files.filter((f) => f.startsWith('clicks'))) {
  test(`seeking ${file} lands within 250 ms`, async () => {
    const { app, ui, engine } = await start();
    try {
      await run(ui, 'queue.playContext', {
        source: { kind: 'tracks', name: '' },
        trackIds: [id(file)],
        index: 0,
      });
      await run(ui, 'playback.pause', {});
      for (const to of [5.5, 2.25, 7.75]) {
        await run(ui, 'player.seek', { to });
        await expect
          .poll(async () => Math.abs((await engineState(engine)).currentTime - to))
          .toBeLessThanOrEqual(0.25);
      }
      // The reported position matches what is heard: a beep sounds at every whole second.
      await run(ui, 'player.seek', { to: 4.6 });
      await expect.poll(async () => (await engineState(engine)).currentTime).toBeCloseTo(4.6, 1);
      const heard = engine.evaluate(async () => {
        const dbg = window.nusicEngineDebug;
        const deadline = performance.now() + 3_000;
        while (performance.now() < deadline) {
          if (dbg.level() > 0.3) return dbg.state().currentTime;
          await new Promise((r) => setTimeout(r, 2));
        }
        return -1;
      });
      await run(ui, 'playback.play', {});
      const offset = (await heard) - 5;
      test.info().annotations.push({ type: 'beep offset (s)', description: offset.toFixed(3) });
      // Chromium seeks VBR MP3 without a Xing/VBRI table by bitrate estimate: ~0.7 s off on
      // this fixture. Spike S3 (ADR-018) decides the remedy; until then this format is exempt.
      if (file !== 'clicks-vbr-noxing.mp3') expect(Math.abs(offset)).toBeLessThanOrEqual(0.25);
    } finally {
      await app.close();
    }
  });
}

test('the queue, position and volume survive a restart, paused; a cold --next plays', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-session-'));
  const tracks = [id('clicks.flac'), id('sine.wav'), id('sine.ogg')];
  const first = await start(userData);
  try {
    await run(first.ui, 'player.shuffle', { on: true });
    await run(first.ui, 'queue.playContext', {
      source: { kind: 'playlist', name: 'Mix' },
      trackIds: tracks,
      index: 0,
    });
    await run(first.ui, 'queue.add', { trackIds: [id('sine.m4a')] });
    await run(first.ui, 'player.volume', { to: 0.6 });
    await run(first.ui, 'player.seek', { to: 4 });
    // Still playing at quit: the position saved is the one at quit, not the last report (4 s).
    await first.ui.waitForTimeout(1_000); // volume reports are debounced by 500 ms
  } finally {
    await first.app.close();
  }
  const second = await start(userData);
  try {
    const snap = await second.ui.evaluate(() => window.nusic.player.snapshot({}));
    expect(snap).toMatchObject({
      ok: true,
      value: { current: tracks[0], shuffle: true, manualTotal: 1, upcomingTotal: 2 },
    });
    await expect
      .poll(() => engineState(second.engine))
      .toMatchObject({ trackId: tracks[0], paused: true, volume: 0.6 });
    const { currentTime } = await engineState(second.engine);
    expect(currentTime).toBeGreaterThan(4.5);
    expect(currentTime).toBeLessThan(6.5);
    await second.ui.waitForTimeout(500);
    expect((await engineState(second.engine)).paused).toBe(true);
  } finally {
    await second.app.close();
  }
  // `--next` at launch arrives before the engine may be up; the play intent must survive.
  const third = await start(userData, ['--next']);
  try {
    await expect
      .poll(() => engineState(third.engine), { timeout: 10_000 })
      .toMatchObject({ trackId: id('sine.m4a'), paused: false });
  } finally {
    await third.app.close();
  }
});

test('after an engine crash the queue and position come back and playback resumes once', async () => {
  const { app, ui } = await start();
  try {
    const tracks = [id('clicks.flac'), id('sine.wav')];
    await run(ui, 'queue.playContext', {
      source: { kind: 'album', name: 'A' },
      trackIds: tracks,
      index: 0,
    });
    const engine = await engineWindow(app);
    await run(ui, 'player.seek', { to: 6 });
    await expect.poll(async () => (await engineState(engine)).currentTime).toBeGreaterThan(6);
    // Let the engine's report reach main.
    await ui.waitForTimeout(300);
    const replacement = app.waitForEvent('window');
    await app.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/engine/'));
      if (wc) process.kill(wc.getOSProcessId(), 'SIGKILL');
    });
    const fresh = await replacement;
    await fresh.waitForLoadState('load');
    await expect
      .poll(async () => fresh.evaluate(() => window.nusicEngineDebug.state()), { timeout: 10_000 })
      .toMatchObject({ trackId: tracks[0], paused: false });
    const { currentTime } = await fresh.evaluate(() => window.nusicEngineDebug.state());
    expect(currentTime).toBeGreaterThan(5.9);
    const snap = await ui.evaluate(() => window.nusic.player.snapshot({}));
    expect(snap).toMatchObject({ ok: true, value: { current: tracks[0], upcomingTotal: 1 } });
  } finally {
    await app.close();
  }
});
