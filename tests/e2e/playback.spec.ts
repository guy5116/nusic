// Engine v1 and queue (phase-1 §1.4): transport, queue, Up Next, seek accuracy, crash recovery.
import { copyFileSync, mkdtempSync, readdirSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { parseFile } from 'music-metadata';
import { burstFreq, SEEK_SECONDS } from '../../scripts/lib/seek-set';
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
  rows: [id: number, title: string, artist: string, durationMs?: number][],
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
      `INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, duration_ms)
       VALUES (?, 1, ?, 1, 1, ?, ?, ?)`,
    );
    const artist = db.prepare(
      `INSERT INTO artists (id, name, name_norm, sort_key) VALUES (?, ?, ?, ?)`,
    );
    const link = db.prepare(
      `INSERT INTO track_artists (track_id, artist_id, role, position) VALUES (?, ?, 'primary', 0)`,
    );
    for (const [tid, title, name, durationMs] of data) {
      track.run(tid, `${String(tid)}.wav`, title, title.toLowerCase(), durationMs ?? null);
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
    // Record which of this queue's tracks main sends the engine. Startup's own load can reach a
    // slow engine after this hook is in place, so only these tracks count.
    await app.evaluate(({ webContents }) => {
      const g = globalThis as unknown as { loaded: number[] };
      g.loaded = [];
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/engine/'));
      if (!wc) throw new Error('no engine');
      const send = wc.send.bind(wc);
      wc.send = (channel: string, ...args: unknown[]) => {
        const p = args[1] as { trackId?: unknown } | undefined;
        if (args[0] === 'player.load' && typeof p?.trackId === 'number' && p.trackId > 9000)
          g.loaded.push(p.trackId);
        send(channel, ...args);
      };
    });
    const loaded = () => app.evaluate(() => (globalThis as unknown as { loaded: number[] }).loaded);
    const loads = async () => (await loaded()).length;
    await run(ui, 'player.repeat', { mode: 'all' });
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [9001, 9002, 9003, 9004, 9005],
      index: 0,
    });
    await expect.poll(loads).toBe(3);
    await ui.waitForTimeout(1_500);
    expect(await loaded()).toEqual([9001, 9002, 9003]);
    // Given up on the third: the deck is paused, and the bar says so.
    expect(await engineState(engine)).toMatchObject({ trackId: 9003, paused: true });
    await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
    // One notice, however many failures.
    await expect(ui.locator('[data-ui="notices"] [role="status"]')).toHaveCount(1);
    const started = Date.now();
    expect((await ui.evaluate(() => window.nusic.player.snapshot({}))).ok).toBe(true);
    expect(Date.now() - started).toBeLessThan(1_000);
  } finally {
    await app.close();
  }
});

test('a track that failed plays once its file is back: selected again, or Play', async () => {
  // nusic-media://track/1 is a.flac, 2 is b.flac (the listing is read once, so 1 stays a.flac).
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-failed-'));
  const [a, away] = [join(dir, 'a.flac'), join(dir, 'a.flac.away')];
  copyFileSync(join(fixtureDir, 'sine.flac'), a);
  copyFileSync(join(fixtureDir, 'sine.flac'), join(dir, 'b.flac'));
  const app = await launch({ env: { NUSIC_FIXTURE_DIR: dir } });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    const playOnly = (trackId: number) =>
      run(ui, 'queue.playContext', {
        source: { kind: 'tracks', name: '' },
        trackIds: [trackId],
        index: 0,
      });
    const plays = (trackId: number) =>
      expect
        .poll(async () => {
          const s = await engineState(engine);
          return s.trackId === trackId && !s.paused && s.currentTime > 0.3;
        })
        .toBe(true);
    const fails = async () => {
      await expect(ui.locator('[data-ui="notices"]')).toContainText('couldn’t play a track');
      await expect.poll(async () => (await engineState(engine)).paused).toBe(true);
      await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
    };

    await playOnly(2);
    await plays(2);
    renameSync(a, away);
    await playOnly(1);
    await fails();
    // Back again (a drive reconnected): selecting the same track loads it again.
    renameSync(away, a);
    await playOnly(1);
    await plays(1);

    // Same with Play on the failed track.
    await playOnly(2);
    await plays(2);
    renameSync(a, away);
    await playOnly(1);
    await fails();
    renameSync(away, a);
    await run(ui, 'playback.play', {});
    await plays(1);
  } finally {
    await app.close();
  }
});

test('a scanned track plays from its library root; a seek in VBR MP3 is marked approximate', async () => {
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-root-'));
  copyFileSync(join(fixtureDir, 'seek-vbr-xing.mp3'), join(music, 'vbr.mp3'));
  copyFileSync(join(fixtureDir, 'sine.flac'), join(music, 'sine.flac'));
  // No NUSIC_FIXTURE_DIR: nusic-media resolves track IDs through the library (resolveTrack).
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    }, music);
    await run(ui, 'library.addFolder', { mode: 'watched' });
    await expect
      .poll(
        async () => {
          const r = await ui.evaluate(() => window.nusic.library.roots({}));
          const root = r.ok ? r.value.roots[0] : undefined;
          return root?.scan === null && root.tracks === 2;
        },
        { timeout: 30_000 },
      )
      .toBe(true);
    const summaries = await ui.evaluate(() => window.nusic.library.trackSummaries({ ids: [1, 2] }));
    if (!summaries.ok) throw new Error(summaries.error.code);
    const byLength = (ms: number) => summaries.value.tracks.find((t) => t.durationMs === ms);
    const [vbr, flac] = [byLength(180_024), byLength(3_000)];
    if (!vbr || !flac) throw new Error(JSON.stringify(summaries.value.tracks));

    const elapsed = ui.locator('[data-ui="now-playing-elapsed"]');
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [vbr.id],
      index: 0,
    });
    await expect.poll(async () => (await engineState(engine)).currentTime).toBeGreaterThan(0.3);
    expect((await engineState(engine)).src).toBe(`nusic-media://track/${String(vbr.id)}`);
    await expect(ui.locator('[data-ui="now-playing-title"]')).toHaveText(vbr.title);
    await expect(ui.locator('[data-ui="now-playing-duration"]')).toHaveText('3:00');
    await expect(elapsed).toHaveAttribute('data-state', 'exact');
    await run(ui, 'player.seek', { to: 60 });
    await expect(elapsed).toHaveAttribute('data-state', 'approximate');
    await expect(elapsed).toContainText('≈1:0');

    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [flac.id],
      index: 0,
    });
    await run(ui, 'player.seek', { to: 1 });
    await expect.poll(async () => (await engineState(engine)).currentTime).toBeGreaterThan(1);
    await expect(elapsed).toHaveAttribute('data-state', 'exact');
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

    // Alt+Up moves the focused entry (the keyboard route for drag and drop), and focus follows it.
    await context.getByRole('row', { name: 'Sea' }).click();
    await ui.keyboard.press('Alt+ArrowUp');
    await expect(context.getByRole('row')).toHaveText(['SeaY', 'BeeX']);
    await expect(context.getByRole('row', { name: 'Sea' })).toBeFocused();
    await expect(context.getByRole('row').first()).toHaveAttribute('aria-rowindex', '1');

    // Dragging a row onto the lower half of another moves it after that row.
    await context
      .getByRole('row', { name: 'Sea' })
      .dragTo(context.getByRole('row', { name: 'Bee' }), { targetPosition: { x: 40, y: 40 } });
    await expect(context.getByRole('row')).toHaveText(['BeeX', 'SeaY']);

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
    await expect(panel.getByRole('button', { name: 'Save as playlist' })).toBeEnabled();
  } finally {
    await app.close();
  }
});

// Seek accuracy on the MediaElementDeck (ADR-018; phase 1 exit criteria, testing.md §4). Each
// second of the seek set starts a burst whose frequency names the second, so the audible position
// after a seek is known exactly; it is compared with currentTime, relative to the WAV reference.
// The last target leaves two bursts before the end: one burst has no spread to expose a glitch.
const SEEK_TARGETS = [0.5, 10.25, 30.75, 95.1, SEEK_SECONDS - 2.4];
/** Allowed |currentTime − audible position| in seconds; null: unbounded, checked for errors only. */
const SEEK_BOUND: Record<string, number | null> = {
  'seek.wav': 0.01,
  'seek.flac': 0.01,
  'seek.m4a': 0.01,
  'seek.opus': 0.01,
  'seek-cbr.mp3': 0.035,
  'seek-vbr-xing.mp3': 0.01 * SEEK_SECONDS,
  'seek.ogg': 1,
  'seek-vbr-noxing.mp3': null,
};
const FREQS = Array.from({ length: 90 }, (_, m) => burstFreq(m));
/** Power ratio a burst's frequency needs over its rivals to identify the second. */
const MIN_MARGIN = 10;
interface Recorder {
  on: boolean;
  chunks: Float32Array[];
  meta: [playbackTime: number, currentTime: number, paused: boolean][];
}

/* eslint-disable @typescript-eslint/no-deprecated -- An AudioWorklet module must be a 'self' file
   under the engine CSP, which injected test code cannot provide; ScriptProcessor needs none (S3).
   The engine's own worklet tap arrives with the BufferDeck handoff (ADR-008, 4.1). */
/** Records what the deck plays (low-passed to drop the noise bed), with both clocks per block. */
async function installRecorder(engine: Page): Promise<void> {
  await engine.evaluate(() => {
    const dbg = window.nusicEngineDebug;
    const tap = dbg.tap();
    const ctx = tap.context;
    const lp1 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5000 });
    const lp2 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5000 });
    const sp = ctx.createScriptProcessor(1024, 2, 1); // writes nothing: silent
    tap.connect(lp1).connect(lp2).connect(sp).connect(ctx.destination);
    const rec: Recorder = { on: false, chunks: [], meta: [] };
    sp.onaudioprocess = (e) => {
      if (!rec.on) return;
      const s = dbg.state();
      rec.chunks.push(new Float32Array(e.inputBuffer.getChannelData(0)));
      rec.meta.push([e.playbackTime, s.currentTime, s.paused]);
    };
    Object.assign(window, { seekRecorder: rec });
  });
}
/* eslint-enable @typescript-eslint/no-deprecated */

/**
 * Seeks `file` to `target` on a freshly loaded element, plays 2.3 s (two bursts past the first
 * 120 ms, which may be cut or muted by the MP3 bit reservoir) and returns, per burst onset, the
 * element time at which it reached Web Audio minus the second it belongs to.
 */
/** Plays `file` from the start; a new src gives the element a fresh media pipeline. */
async function playFresh(ui: Page, engine: Page, file: string): Promise<void> {
  await run(ui, 'queue.playContext', {
    source: { kind: 'tracks', name: '' },
    trackIds: [id(file)],
    index: 0,
  });
  await expect
    .poll(async () => {
      const s = await engineState(engine);
      return s.trackId === id(file) && !s.paused && s.currentTime > 0.05;
    })
    .toBe(true);
}

async function seekOffsets(
  ui: Page,
  engine: Page,
  file: string,
  target: number,
  /** Seconds of audio to record after the seek. */
  seconds = 2.3,
): Promise<{
  offsets: number[];
  ambiguous: number;
  played: number;
  margin: number;
  /** Every onset found, for the failure message: second@time×margin. */
  trace: string;
}> {
  await playFresh(ui, engine, file);
  await run(ui, 'playback.pause', {});
  await run(ui, 'player.seek', { to: target });
  await expect
    .poll(async () => {
      const s = await engineState(engine);
      return s.paused && !s.seeking && Math.abs(s.currentTime - target) < 0.001;
    })
    .toBe(true);
  await engine.evaluate(() => {
    const rec = (window as unknown as { seekRecorder: Recorder }).seekRecorder;
    rec.chunks = [];
    rec.meta = [];
    rec.on = true;
  });
  await run(ui, 'playback.play', {});
  await engine.evaluate(
    async ([want, from]) => {
      const rec = (window as unknown as { seekRecorder: Recorder }).seekRecorder;
      const sr = window.nusicEngineDebug.tap().context.sampleRate;
      const deadline = performance.now() + 2_000 * want + 2_000;
      for (;;) {
        const played = rec.meta.filter((m) => !m[2]).length;
        const s = window.nusicEngineDebug.state();
        const ended = played > 0 && s.paused;
        // Unpaused blocks count from play(), before a slow media pipeline delivers audio; the
        // element's clock only moves once it does.
        const heard = played * 1024 >= want * sr && s.currentTime - from >= want;
        if (heard || ended || performance.now() > deadline) break;
        await new Promise((r) => setTimeout(r, 20));
      }
    },
    [seconds, target] as const,
  );
  await run(ui, 'playback.pause', {});
  const { onsets, played } = await engine.evaluate(
    ([freqs, from]) => {
      const rec = (window as unknown as { seekRecorder: Recorder }).seekRecorder;
      rec.on = false;
      const sr = window.nusicEngineDebug.tap().context.sampleRate;
      const B = 1024;
      const x = new Float32Array(rec.chunks.length * B);
      rec.chunks.forEach((c, i) => {
        x.set(c, i * B);
      });
      const clock = (j: number, k: 0 | 1): number => rec.meta[j]?.[k] ?? NaN;
      const playing = rec.meta.flatMap((m, j) => (m[2] ? [] : [j]));
      const j0 = playing[0] ?? 0;
      // The element clock against the audio clock, over the steady part of playback.
      const offs = playing
        .filter((j) => j >= j0 + 10)
        .map((j) => clock(j, 1) - clock(j, 0))
        .sort((a, b) => a - b);
      const offset = offs[offs.length >> 1] ?? NaN;
      const power = (i0: number, len: number, f: number): number => {
        const c = 2 * Math.cos((2 * Math.PI * f) / sr);
        let s1 = 0;
        let s2 = 0;
        for (let i = i0; i < i0 + len && i < x.length; i++) {
          const s0 = (x[i] ?? 0) + c * s1 - s2;
          s2 = s1;
          s1 = s0;
        }
        return s1 * s1 + s2 * s2 - c * s1 * s2;
      };
      const found: { m: number; at: number; margin: number }[] = [];
      let lastAbove = -Infinity;
      for (let i = j0 * B; i < x.length; i++) {
        if (Math.abs(x[i] ?? 0) <= 0.15) continue;
        const onset = i - lastAbove > 0.3 * sr && i + 0.05 * sr < x.length;
        lastAbove = i;
        if (!onset) continue;
        const j = Math.floor(i / B);
        const t = clock(j, 0) + (i % B) / sr + offset;
        if (t - from < 0.12) continue;
        const powers = freqs.map((f) =>
          power(i + Math.round(0.005 * sr), Math.round(0.04 * sr), f),
        );
        const m = powers.indexOf(Math.max(...powers));
        // How clearly it wins over every candidate at least two steps (80 Hz) away.
        const rival = Math.max(...powers.filter((_, n) => Math.abs(n - m) >= 2));
        found.push({ m, at: t, margin: (powers[m] ?? 0) / rival });
      }
      return { onsets: found, played: (playing.length * B) / sr };
    },
    [FREQS, target] as const,
  );
  // Burst m sounds at seconds m, m + 90, …: take the one nearest to where the element says it is.
  // A burst whose frequency does not clearly win (a tap glitch inside it) names no second.
  const offsets = onsets
    .filter((o) => o.margin >= MIN_MARGIN)
    .map((o) => o.at - (o.m + 90 * Math.round((o.at - o.m) / 90)));
  const margin = Math.min(...onsets.map((o) => o.margin));
  const trace = onsets
    .map((o) => `${String(o.m)}@${o.at.toFixed(3)}×${o.margin.toFixed(0)}`)
    .join(' ');
  return { offsets, ambiguous: onsets.length - offsets.length, played, margin, trace };
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? (s[m] ?? NaN) : ((s[m - 1] ?? NaN) + (s[m] ?? NaN)) / 2;
};

test('seeking lands within each format class’s bound (ADR-018)', async () => {
  test.setTimeout(300_000);
  const seekFiles = Object.keys(SEEK_BOUND);
  const { app, ui, engine } = await start();
  try {
    // The library's durations, read as the scanner reads them (music-metadata, duration: true).
    const durations = new Map<string, number>();
    for (const f of seekFiles) {
      const meta = await parseFile(join(fixtureDir, f), { duration: true, skipCovers: true });
      durations.set(f, Math.round((meta.format.duration ?? 0) * 1000));
    }
    await seedTracks(
      app,
      seekFiles.map((f) => [id(f), f, `Seek set ${f}`, durations.get(f) ?? 0]),
    );
    await installRecorder(engine);

    // Target by target, so every measurement loads a different file than the one before.
    const D = new Map<string, number[]>(seekFiles.map((f) => [f, []]));
    /** Seconds of audio played after each seek; near the end this is (end − audible start). */
    const played = new Map<string, number[]>(seekFiles.map((f) => [f, []]));
    const margins = new Map<string, number[]>(seekFiles.map((f) => [f, []]));
    for (const target of SEEK_TARGETS) {
      // Two bursts at every target (testing.md §4); a single one is never enough (ADR-045).
      const needed = 2;
      for (const [n, file] of seekFiles.entries()) {
        let r = await seekOffsets(ui, engine, file, target);
        const spread = Math.max(...r.offsets) - Math.min(...r.offsets);
        if (spread > 0.001 || r.ambiguous > 0 || r.offsets.length < needed) {
          // Probably a tap glitch (a slow runner can drop a recorder buffer): once more, on a
          // freshly loaded element, recording a burst longer.
          await playFresh(ui, engine, seekFiles[n === 0 ? 1 : 0] ?? file);
          r = await seekOffsets(ui, engine, file, target, 3.3);
        }
        expect.soft(r.played, `${file} at ${String(target)} s plays`).toBeGreaterThan(0.2);
        if (SEEK_BOUND[file] !== null)
          expect
            .soft(
              r.offsets.length,
              `${file} at ${String(target)} s: bursts (played ${r.played.toFixed(2)} s; onsets ${r.trace || 'none'})`,
            )
            .toBeGreaterThanOrEqual(needed);
        D.get(file)?.push(median(r.offsets));
        played.get(file)?.push(r.played);
        margins.get(file)?.push(r.margin);
      }
    }
    // The pipeline's constant latency, measured on the reference.
    const ref = median(D.get('seek.wav') ?? []);
    for (const file of seekFiles) {
      const errors = (D.get(file) ?? []).map((d) => d - ref);
      test.info().annotations.push({
        type: `${file} error (ms)`,
        description: errors.map((e) => (e * 1000).toFixed(1)).join(', '),
      });
      test.info().annotations.push({
        type: `${file} weakest burst margin`,
        description: Math.min(...(margins.get(file) ?? [])).toFixed(0),
      });
      const bound = SEEK_BOUND[file];
      if (bound === null || bound === undefined) continue;
      errors.forEach((e, i) => {
        // Near the end, audio that really starts early plays longer than the reference's.
        const tail = `played ${String(played.get(file)?.[i])} s, WAV ${String(played.get('seek.wav')?.[i])} s`;
        expect
          .soft(Math.abs(e), `${file} at ${String(SEEK_TARGETS[i])} s (${tail})`)
          .toBeLessThanOrEqual(bound);
      });
    }

    // Unbounded (MP3 without a Xing header): the element guesses its duration from the first
    // frame's bitrate; the deck and the progress bar use the library's (ADR-018).
    const noXing = 'seek-vbr-noxing.mp3';
    await run(ui, 'queue.playContext', {
      source: { kind: 'tracks', name: '' },
      trackIds: [id(noXing)],
      index: 0,
    });
    await run(ui, 'playback.pause', {});
    await expect
      .poll(async () => (await engineState(engine)).elementDuration)
      .toBeGreaterThan(SEEK_SECONDS * 2);
    const { duration, elementDuration } = await engineState(engine);
    expect(Math.abs(duration * 1000 - (durations.get(noXing) ?? 0))).toBeLessThanOrEqual(50);
    test.info().annotations.push({
      type: `${noXing} element duration (s)`,
      description: elementDuration.toFixed(1),
    });
    await expect(ui.locator('[data-ui="now-playing-duration"]')).toHaveText('3:00');
  } finally {
    await app.close();
  }
});

test('the queue, position and volume survive a restart, paused; a cold --next plays', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-session-'));
  const tracks = [id('seek.flac'), id('sine.wav'), id('sine.ogg')];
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
    // The restored track shows in the bar without being announced: nothing started playing.
    const bar = second.ui.locator('[data-ui="now-playing"]');
    await expect(bar.locator('[data-ui="now-playing-title"]')).not.toHaveText('');
    await expect(bar.locator('[data-ui="now-playing-announcer"]')).toHaveText('');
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
    const tracks = [id('seek.flac'), id('sine.wav')];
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
