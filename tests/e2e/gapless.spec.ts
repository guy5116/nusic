// Engine v2 (phase-4 §4.1, ADR-220–225): gapless joins, the element → buffer handoff, click →
// audio at the start of a run, equal-power crossfades, skip silence, the fallback crossfade and
// the decoded-buffer cap. Measured on the engine's worklet tap (testing.md §4, ADR-045).
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { parseFile } from 'music-metadata';
import { analyzeJoin } from '../../scripts/lib/seam';
import type { CommandArgs, CommandId } from '../../src/shared/commands';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

interface Row {
  file: string;
  album?: [id: number, track: number];
  silence?: [startMs: number, endMs: number | null];
  /** What 4.2's analyzer measured: integrated loudness (LUFS) and true peak (dBTP). */
  loudness?: [lufs: number, truePeak: number];
}

/** nusic-media://track/<n> serves the n-th audio file of the folder (src/main/dev-fixtures.ts). */
const idIn = (dir: string) => {
  const files = readdirSync(dir)
    .filter((f) => /\.(mp3|m4a|opus|ogg|flac|wav)$/i.test(f))
    .sort();
  return (file: string): number => {
    const i = files.indexOf(file);
    if (i < 0) throw new Error(`missing fixture ${file}`);
    return i + 1;
  };
};
const id = idIn(fixtureDir);

/** Library rows for fixtures: durations as the scanner reads them, albums, silence offsets. */
async function seed(app: ElectronApplication, dir: string, rows: Row[]): Promise<void> {
  const ids = idIn(dir);
  const data = await Promise.all(
    rows.map(async (r) => {
      const meta = await parseFile(join(dir, r.file), { duration: true, skipCovers: true });
      return { ...r, id: ids(r.file), durationMs: Math.round((meta.format.duration ?? 0) * 1000) };
    }),
  );
  await app.evaluate(({ app: electronApp }, tracks) => {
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
    const album = db.prepare(
      `INSERT OR IGNORE INTO albums (id, title, title_norm, identity_key) VALUES (?, ?, ?, ?)`,
    );
    const track = db.prepare(
      `INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, duration_ms,
         album_id, track_no, silence_start_ms, silence_end_ms, lufs, true_peak)
       VALUES (?, 1, ?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const t of tracks) {
      if (t.album)
        album.run(t.album[0], `Album ${String(t.album[0])}`, 'a', `k${String(t.album[0])}`);
      track.run(
        t.id,
        t.file,
        t.file,
        t.file,
        t.durationMs,
        t.album?.[0] ?? null,
        t.album?.[1] ?? null,
        t.silence?.[0] ?? null,
        t.silence?.[1] ?? null,
        t.loudness?.[0] ?? null,
        t.loudness?.[1] ?? null,
      );
    }
    db.close();
  }, data);
}

async function run<Id extends CommandId>(ui: Page, cmd: Id, args: CommandArgs<Id>): Promise<void> {
  const r = await ui.evaluate(
    ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'palette' }),
    [cmd, args] as const,
  );
  expect(r).toEqual({ ok: true, value: {} });
}

const playAll = (ui: Page, trackIds: number[]) =>
  run(ui, 'queue.playContext', { source: { kind: 'tracks', name: '' }, trackIds, index: 0 });

const setting = async (ui: Page, settingId: string, value: unknown) => {
  const r = await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
    settingId,
    value,
  ] as const);
  expect(r.ok).toBe(true);
};

const engineState = (engine: Page) => engine.evaluate(() => window.nusicEngineDebug.state());

/** Starts recording the mix on the engine's tap; await the result once the audio is in. */
function record(engine: Page, seconds: number) {
  return engine.evaluate(async (s) => {
    const d = window.nusicEngineDebug;
    return d.capture(Math.round(s * d.state().sampleRate));
  }, seconds);
}

async function quiet(ui: Page, engine: Page): Promise<void> {
  await run(ui, 'playback.pause', {});
  await expect.poll(async () => (await engineState(engine)).paused).toBe(true);
  await engine.waitForTimeout(300);
}

/** Amplitude of `freq` over x[from, from + len) through a Hann window. */
function tone(x: number[], from: number, len: number, freq: number, rate: number): number {
  let re = 0;
  let im = 0;
  let sum = 0;
  for (let i = 0; i < len; i++) {
    const w = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (len - 1));
    const v = (x[from + i] ?? 0) * w;
    const ph = (2 * Math.PI * freq * (from + i)) / rate;
    re += v * Math.cos(ph);
    im -= v * Math.sin(ph);
    sum += w;
  }
  return (2 * Math.hypot(re, im)) / sum;
}

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let engine: Page;

const FORMATS = ['wav', 'flac', 'mp3', 'm4a', 'ogg', 'opus'];

test.beforeAll(async () => {
  app = await launch({ env: { NUSIC_FIXTURE_DIR: fixtureDir } });
  ui = await uiWindow(app);
  engine = await engineWindow(app);
  await seed(app, fixtureDir, [
    ...FORMATS.flatMap((ext, i): Row[] => [
      { file: `gapless-1.${ext}`, album: [10 + i, 1] },
      { file: `gapless-2.${ext}`, album: [10 + i, 2] },
    ]),
    { file: 'noise-8s.wav', album: [30, 1] },
    { file: 'noise.mp3', album: [30, 2] },
    { file: 'seek.flac', album: [40, 1] },
    { file: 'seek.wav', album: [40, 2] },
    // Normalized to −14 LUFS (auto is track gain for a track list): −6 dB and +3 dB (ADR-236).
    { file: 'sine.wav', loudness: [-8, -3] },
    { file: 'tone-660.wav', loudness: [-17, -10] },
    { file: 'sine.flac', silence: [1_000, 2_000] },
    { file: 'tone-440.wav', silence: [500, null] },
  ]);
});

test.afterAll(async () => {
  await app.close();
});

test('a sine split across two files joins with no gap in every format at 44.1 and 48 kHz', async () => {
  // phase-4 exit criterion: rendered offline through the engine's graph and BufferDeck scheduling.
  const results: string[] = [];
  for (const ext of FORMATS)
    for (const rate of [44_100, 48_000]) {
      const r = await engine.evaluate(
        ([ids, sr]) =>
          window.nusicEngineDebug.renderGapless(ids, sr, { before: 12_000, after: 15_000 }),
        [[id(`gapless-1.${ext}`), id(`gapless-2.${ext}`)] as [number, number], rate] as const,
      );
      const j = analyzeJoin(r.samples, rate, 12_000);
      results.push(
        `${ext}@${String(rate)}: ${j.gap.toFixed(1)} frames, resid ${j.maxResidRel.toFixed(3)}, step ${j.stepRatio.toFixed(2)}, frames ${r.frames.join('+')}`,
      );
      expect.soft(Math.abs(j.gapMs), `${ext} at ${String(rate)} Hz: gap`).toBeLessThan(5);
      expect.soft(j.maxResidRel, `${ext} at ${String(rate)} Hz: residual`).toBeLessThan(0.1);
      // decodeAudioData trims encoder delay and padding (ADR-008): 3 s each, exactly.
      expect.soft(r.frames, `${ext} at ${String(rate)} Hz: decoded`).toEqual([3 * rate, 3 * rate]);
    }
  test.info().annotations.push({ type: 'joins', description: results.join('; ') });
});

test('a gapless run hands off to buffers and joins with no gap or click, live', async () => {
  for (const ext of ['flac', 'mp3']) {
    const [a, b] = [id(`gapless-1.${ext}`), id(`gapless-2.${ext}`)];
    const rec = record(engine, 4.5);
    await playAll(ui, [a, b]);
    const { start, samples } = await rec;
    const s = await engineState(engine);
    expect(s).toMatchObject({ trackId: b, deck: 'buffer' });
    const boundary = s.joins.findLast((j) => j.trackId === b);
    expect(boundary?.kind, `${ext}: ${JSON.stringify(s.joins)}`).toBe('gapless');
    expect(s.handoffs.length).toBeGreaterThan(0);
    const seam = Math.round((boundary?.at ?? 0) * s.sampleRate) - start;
    const j = analyzeJoin(samples, s.sampleRate, seam);
    test.info().annotations.push({ type: `${ext} live join`, description: JSON.stringify(j) });
    expect(Math.abs(j.gapMs), ext).toBeLessThan(5);
    expect(j.maxResidRel, ext).toBeLessThan(0.1);
    // No click: no sample step steeper than the sine's own (1.0) by much.
    expect(j.stepRatio, ext).toBeLessThan(1.5);
    await quiet(ui, engine);
  }
});

test('play, pause and seek on a BufferDeck keep it playing and the next join exact', async () => {
  // An OS Play while playing must not restart the buffer (ADR-007); a resume or a seek restarts
  // it on a known frame, so the join queued on its end stays sample-exact (ADR-008).
  const [a, b] = [id('gapless-1.flac'), id('gapless-2.flac')];
  await playAll(ui, [a, b]);
  await expect
    .poll(async () => {
      const s = await engineState(engine);
      return s.trackId === a && s.deck === 'buffer';
    })
    .toBe(true);
  // Well past the handoff, so a restart from the handoff's offset would show.
  await engine.waitForTimeout(400);
  const before = (await engineState(engine)).currentTime;
  await run(ui, 'playback.play', {});
  await engine.waitForTimeout(200);
  expect((await engineState(engine)).currentTime).toBeGreaterThan(before + 0.1);
  await run(ui, 'playback.pause', {});
  await expect.poll(async () => (await engineState(engine)).paused).toBe(true);
  await run(ui, 'playback.play', {});
  await run(ui, 'player.seek', { to: 0.5 });
  const { start, samples } = await record(engine, 3.5);
  const s = await engineState(engine);
  expect(s).toMatchObject({ trackId: b, deck: 'buffer' });
  const boundary = s.joins.findLast((j) => j.trackId === b);
  expect(boundary?.kind).toBe('gapless');
  const j = analyzeJoin(
    samples,
    s.sampleRate,
    Math.round((boundary?.at ?? 0) * s.sampleRate) - start,
  );
  test.info().annotations.push({ type: 'join after seek', description: JSON.stringify(j) });
  expect(Math.abs(j.gapMs)).toBeLessThan(5);
  expect(j.maxResidRel).toBeLessThan(0.1);
  expect(j.stepRatio).toBeLessThan(1.5);
  await quiet(ui, engine);
});

test('the element → buffer handoff lands within ±1 frame of the element (noise)', async () => {
  // phase-4 exit criterion. Before the handoff the tap hears the element; after it, the buffer.
  // Where each stretch sits in the decoded file must agree, and match the frame the engine chose.
  const noise = id('noise-8s.wav');
  const before = (await engineState(engine)).handoffs.length;
  const rec = record(engine, 2.5);
  await playAll(ui, [noise, id('noise.mp3')]);
  const { start, samples } = await rec;
  const s = await engineState(engine);
  const h = s.handoffs[before];
  if (!h) throw new Error(`no handoff: ${JSON.stringify(s.handoffs)}`);
  await quiet(ui, engine);
  const ref = await engine.evaluate(async (track) => {
    const ctx = window.nusicEngineDebug.tap().context;
    const b = await ctx.decodeAudioData(
      await (await fetch(`nusic-media://track/${String(track)}`)).arrayBuffer(),
    );
    const l = b.getChannelData(0);
    const r = b.getChannelData(1);
    return Array.from(l, (v, i) => (v + (r[i] ?? 0)) / 2);
  }, noise);
  /** Where rec[from, from + 1024) sits in the reference, searched over [lo, hi]. */
  const find = (from: number, lo: number, hi: number): { at: number; peak: number } => {
    let best = { at: -1, peak: -1 };
    const n = 1024;
    let tt = 0;
    for (let i = 0; i < n; i++) tt += (samples[from + i] ?? 0) ** 2;
    for (let k = Math.max(0, lo); k <= Math.min(ref.length - n, hi); k++) {
      let dot = 0;
      let rr = 0;
      for (let i = 0; i < n; i++) {
        const r = ref[k + i] ?? 0;
        dot += (samples[from + i] ?? 0) * r;
        rr += r * r;
      }
      const peak = dot / Math.sqrt(tt * rr || 1);
      if (peak > best.peak) best = { at: k, peak };
    }
    return best;
  };
  const t = h.frame - start; // the handoff, in the recording
  const pre = find(t - 2048, 0, ref.length);
  const elementAtT = pre.at + 2048; // the element's frame at the handoff
  const post = find(t + 1024, elementAtT + 1024 - 50, elementAtT + 1024 + 50);
  test.info().annotations.push({
    type: 'handoff',
    description: `engine offset ${String(h.offset)} (peak ${h.peak.toFixed(4)}), element ${String(elementAtT)} (${pre.peak.toFixed(4)}), after ${String(post.at - 1024)} (${post.peak.toFixed(4)})`,
  });
  expect(pre.peak).toBeGreaterThan(0.99);
  expect(post.peak).toBeGreaterThan(0.99);
  expect(Math.abs(h.offset - elementAtT)).toBeLessThanOrEqual(1);
  expect(Math.abs(post.at - 1024 - elementAtT)).toBeLessThanOrEqual(1);
});

test('a play at the start of a gapless run never waits on a decode: click → audio as the element', async () => {
  // testing.md §8: < 150 ms from the command to the first frame rendered by the graph. 180 s
  // tracks take hundreds of ms to decode, so a run that waited for one would miss it. The seek
  // set's first sound is the burst at exactly 1 s, so that second is taken off.
  const measure = async (trackIds: number[]) => {
    await quiet(ui, engine);
    const handoffs = (await engineState(engine)).handoffs.length;
    await engine.evaluate(() => {
      (window as unknown as { onset: Promise<number> }).onset = window.nusicEngineDebug.onset(1e-3);
    });
    const sent = await ui.evaluate(async (ids) => {
      const t = performance.timeOrigin + performance.now();
      await window.nusic.commands.dispatch({
        id: 'queue.playContext',
        args: { source: { kind: 'tracks', name: '' }, trackIds: ids, index: 0 },
        origin: 'palette',
      });
      return t;
    }, trackIds);
    const frame = await engine.evaluate(
      () => (window as unknown as { onset: Promise<number> }).onset,
    );
    const s = await engineState(engine);
    const load = s.lastLoad ?? { ctx: NaN, wall: NaN };
    const ipc = load.wall - sent;
    const render = (frame / s.sampleRate - 1 - load.ctx) * 1000;
    // Started on the element: still there, or handed off to its buffers since (a fast runner
    // decodes before the state is read).
    const onElement = s.deck === 'element' || s.handoffs.length > handoffs;
    return { total: ipc + render, ipc, render, onElement };
  };
  const latency = await engine.evaluate(() => {
    const c = window.nusicEngineDebug.tap().context as AudioContext;
    return { output: c.outputLatency * 1000, base: c.baseLatency * 1000 };
  });
  const element: number[] = [];
  const runStart: number[] = [];
  for (let i = 0; i < 3; i++) {
    // Each play loads a track other than the one before, so the element starts from scratch.
    const single = await measure([id('seek.wav')]);
    const gapless = await measure([id('seek.flac'), id('seek.wav')]);
    // The run starts on the element; its buffers come later.
    expect(gapless.onElement).toBe(true);
    element.push(single.total);
    runStart.push(gapless.total);
  }
  const median = (xs: number[]) => [...xs].sort((x, y) => x - y)[1] ?? NaN;
  test.info().annotations.push({
    type: 'click → audio (ms)',
    description: `element ${element.map((x) => x.toFixed(1)).join(', ')}; gapless run ${runStart.map((x) => x.toFixed(1)).join(', ')}; outputLatency ${latency.output.toFixed(1)}, baseLatency ${latency.base.toFixed(1)}`,
  });
  expect(median(element)).toBeLessThan(150);
  expect(median(runStart)).toBeLessThan(150);
  await quiet(ui, engine);
});

/**
 * sine.wav is ffmpeg's sine at 1/8 full scale, upmixed to stereo at −3 dB; tone-660.wav ours at
 * 1/2. Then their normalization gains.
 */
const LEVEL_440 = 0.125 * Math.SQRT1_2 * 10 ** (-6 / 20);
const LEVEL_660 = 0.5 * 10 ** (3 / 20);

test('a crossfade is equal-power, each track at its own normalization gain', async () => {
  const [a, b] = [id('sine.wav'), id('tone-660.wav')];
  await setting(ui, 'playback.crossfadeSeconds', 1.5);
  try {
    const rec = record(engine, 4.5);
    await playAll(ui, [a, b]);
    const { start, samples } = await rec;
    const s = await engineState(engine);
    const fade = s.joins.findLast((j) => j.trackId === b);
    // The join timer runs on the element's clock, so the fade may start a render burst late and
    // be that much shorter: it never runs past the end of the outgoing track.
    expect(fade?.kind).toBe('crossfade');
    expect(fade?.fade).toBeGreaterThan(1.4);
    expect(fade?.fade).toBeLessThanOrEqual(1.5);
    const sr = s.sampleRate;
    const at = Math.round((fade?.at ?? 0) * sr) - start;
    const len = Math.round((fade?.fade ?? 0) * sr);
    const win = Math.round(0.04 * sr);
    const A = tone(samples, at - Math.round(0.3 * sr), win, 440, sr);
    const B = tone(samples, at + len + Math.round(0.2 * sr), win, 660, sr);
    // Each track at its own gain (ADR-237): one shared stage would take the outgoing track to the
    // incoming one's +3 dB as the fade starts, and the curve check below would fail too.
    expect(Math.abs(A / LEVEL_440 - 1)).toBeLessThan(0.05);
    expect(Math.abs(B / LEVEL_660 - 1)).toBeLessThan(0.05);
    const worst = { sum: 0, curve: 0 };
    for (let k = 1; k < 15; k++) {
      const from = at + Math.round((k / 15) * len) - win / 2;
      const out = tone(samples, from, win, 440, sr) / A;
      const inn = tone(samples, from, win, 660, sr) / B;
      const theta = ((from + win / 2 - at) / len) * (Math.PI / 2);
      worst.sum = Math.max(worst.sum, Math.abs(out ** 2 + inn ** 2 - 1));
      worst.curve = Math.max(
        worst.curve,
        Math.abs(out - Math.cos(theta)),
        Math.abs(inn - Math.sin(theta)),
      );
    }
    test
      .info()
      .annotations.push({ type: 'crossfade', description: JSON.stringify({ A, B, ...worst }) });
    expect(worst.sum).toBeLessThan(0.05);
    expect(worst.curve).toBeLessThan(0.05);
    expect(s).toMatchObject({ trackId: b, deck: 'element' });
  } finally {
    await setting(ui, 'playback.crossfadeSeconds', 0);
    await quiet(ui, engine);
  }
});

test('a seek during a crossfade ends the fade at once (ADR-227)', async () => {
  const [a, b] = [id('sine.wav'), id('tone-660.wav')];
  await setting(ui, 'playback.crossfadeSeconds', 1.5);
  try {
    const joins = (await engineState(engine)).joins.length;
    await playAll(ui, [a, b]);
    await expect
      .poll(async () => (await engineState(engine)).joins.length, { intervals: [20] })
      .toBeGreaterThan(joins);
    await run(ui, 'player.seek', { to: 1 });
    await engine.waitForTimeout(100);
    const s = await engineState(engine);
    // Only the incoming track plays, at full level; the outgoing element has stopped.
    expect(s).toMatchObject({ trackId: b, elementsPlaying: 1 });
    expect(s.currentTime).toBeGreaterThanOrEqual(1);
    const { samples } = await record(engine, 0.3);
    const win = Math.round(0.2 * s.sampleRate);
    const out = tone(samples, 0, win, 440, s.sampleRate);
    const inn = tone(samples, 0, win, 660, s.sampleRate);
    test.info().annotations.push({
      type: 'after the seek',
      description: `440 ${String(out)}, 660 ${String(inn)}`,
    });
    expect(out).toBeLessThan(0.02 * inn);
  } finally {
    await setting(ui, 'playback.crossfadeSeconds', 0);
    await quiet(ui, engine);
  }
});

test('skip silence starts and ends tracks at the analyzer’s offsets (injected)', async () => {
  // 4.2 supplies the offsets (ADR-224); here they are seeded: sine.flac sounds 1.0–2.0 s,
  // tone-440.wav from 0.5 s.
  const [a, b] = [id('sine.flac'), id('tone-440.wav')];
  await setting(ui, 'playback.skipSilence', true);
  try {
    await playAll(ui, [a, b]);
    await expect.poll(async () => (await engineState(engine)).trackId).toBe(a);
    expect((await engineState(engine)).currentTime).toBeGreaterThanOrEqual(1);
    await expect
      .poll(async () => (await engineState(engine)).trackId, { timeout: 5_000, intervals: [50] })
      .toBe(b);
    const s = await engineState(engine);
    // b starts at 0.5 s, and a was cut after about one second of sound (1.0–2.0 s).
    expect(s.currentTime).toBeGreaterThanOrEqual(0.5);
    expect(s.currentTime).toBeLessThan(0.8);
    const cut = s.joins.findLast((j) => j.trackId === b);
    expect(cut).toMatchObject({ kind: 'cut' });
    // The cut stopped the outgoing element.
    expect(s.elementsPlaying).toBe(1);
    const played = (cut?.at ?? 0) - (s.lastLoad?.ctx ?? 0);
    expect(played).toBeGreaterThan(0.9);
    expect(played).toBeLessThan(1.3);
  } finally {
    await setting(ui, 'playback.skipSilence', false);
    await quiet(ui, engine);
  }
});

/** The engine's position and its clock, read together. */
const clock = (engine: Page) =>
  engine.evaluate(() => ({
    at: window.nusicEngineDebug.state().currentTime,
    wall: performance.now(),
  }));

test('speed ≠ 1× switches to the element deck and back without losing position', async () => {
  // phase-4 exit criterion (§4.4). seek.flac and seek.wav are an album: a gapless run.
  const [a, b] = [id('seek.flac'), id('seek.wav')];
  await playAll(ui, [a, b]);
  try {
    await expect
      .poll(
        async () => {
          const s = await engineState(engine);
          return s.trackId === a && s.deck === 'buffer' && s.currentTime > 1;
        },
        { timeout: 10_000 },
      )
      .toBe(true);
    const before = await clock(engine);
    await run(ui, 'player.speed', { rate: 1.5 });
    await expect
      .poll(async () => {
        const s = await engineState(engine);
        return [s.trackId, s.deck, s.speed, s.elementRate, s.paused];
      })
      .toEqual([a, 'element', 1.5, 1.5, false]);
    const on = await clock(engine);
    // Where it was, plus at most what the time since allows at 1.5× (and a little for the reads).
    const most = (from: { at: number; wall: number }, to: { wall: number }): number =>
      from.at + ((to.wall - from.wall) / 1000) * 1.5 + 0.25;
    expect(on.at).toBeGreaterThan(before.at - 0.01); // the element rounds to µs
    expect(on.at).toBeLessThan(most(before, on));
    await engine.waitForTimeout(1_000);
    const later = await clock(engine);
    const rate = (later.at - on.at) / ((later.wall - on.wall) / 1000);
    expect(rate).toBeGreaterThan(1.35);
    expect(rate).toBeLessThan(1.65);

    // Back at 1×, the run hands off to a buffer again, where the element was.
    const handoffs = (await engineState(engine)).handoffs.length;
    const left = await clock(engine);
    await run(ui, 'player.speed', { rate: 1 });
    await expect
      .poll(
        async () => {
          const s = await engineState(engine);
          return [s.trackId, s.deck, s.speed, s.handoffs.length > handoffs];
        },
        { timeout: 10_000 },
      )
      .toEqual([a, 'buffer', 1, true]);
    const back = await clock(engine);
    expect(back.at).toBeGreaterThan(left.at - 0.01);
    expect(back.at).toBeLessThan(most(left, back));

    // At another speed the join is no longer gapless: a short crossfade between elements.
    await run(ui, 'player.speed', { rate: 1.5 });
    await run(ui, 'player.seek', { to: 177 });
    await expect.poll(async () => (await engineState(engine)).trackId, { timeout: 8_000 }).toBe(b);
    const s = await engineState(engine);
    expect(s.joins.findLast((j) => j.trackId === b)?.kind).toBe('fallback');
    expect(s).toMatchObject({ deck: 'element', elementRate: 1.5 });
  } finally {
    await run(ui, 'player.speed', { rate: 1 });
    await quiet(ui, engine);
  }
});

test('another speed keeps the pitch', async () => {
  const rec = record(engine, 2);
  await run(ui, 'player.speed', { rate: 2 });
  try {
    await playAll(ui, [id('sine.wav')]);
    const { samples } = await rec;
    const s = await engineState(engine);
    const len = Math.round(0.25 * s.sampleRate);
    let at = samples.findIndex((v) => Math.abs(v) > 0.01);
    expect(at).toBeGreaterThanOrEqual(0);
    at += Math.round(0.1 * s.sampleRate);
    // 440 Hz stays 440 Hz; without pitch preservation it would be 880.
    expect(tone(samples, at, len, 440, s.sampleRate)).toBeGreaterThan(
      4 * tone(samples, at, len, 880, s.sampleRate),
    );
  } finally {
    await run(ui, 'player.speed', { rate: 1 });
    await quiet(ui, engine);
  }
});

test('an A–B loop holds the track between its points, then lets it go on', async () => {
  const [a, b] = [id('seek.flac'), id('seek.wav')];
  await playAll(ui, [a, b]);
  try {
    await expect
      .poll(async () => (await engineState(engine)).currentTime, { timeout: 10_000 })
      .toBeGreaterThan(1);
    await run(ui, 'player.abLoop', {});
    await expect.poll(async () => (await engineState(engine)).loop?.b).toBeNull();
    await engine.waitForTimeout(800);
    await run(ui, 'player.abLoop', {});
    await expect.poll(async () => typeof (await engineState(engine)).loop?.b).toBe('number');
    const loop = (await engineState(engine)).loop ?? { a: 0, b: 0 };
    const [from, to] = [loop.a, loop.b ?? 0];
    expect(to - from).toBeGreaterThan(0.6);
    await expect(ui.locator('[data-ui="now-playing-ab-loop"]')).toHaveAttribute('data-state', 'on');
    const seen: number[] = [];
    for (let i = 0; i < 30; i++) {
      seen.push((await engineState(engine)).currentTime);
      await engine.waitForTimeout(100);
    }
    expect(Math.min(...seen)).toBeGreaterThanOrEqual(from - 0.05);
    expect(Math.max(...seen)).toBeLessThan(to + 0.15);
    const wraps = seen.filter((t, i) => i > 0 && t < (seen[i - 1] ?? 0)).length;
    expect(wraps).toBeGreaterThanOrEqual(2);

    await run(ui, 'player.abLoop', {});
    await expect.poll(async () => (await engineState(engine)).loop).toBeNull();
    await expect
      .poll(async () => (await engineState(engine)).currentTime, { timeout: 5_000 })
      .toBeGreaterThan(to + 0.5);
  } finally {
    await quiet(ui, engine);
  }
});

test('the sleep fade takes the mix down, pauses, and a transport command calls it off', async () => {
  // Main sends `player.sleep` when the timer runs out (player.test.ts); here it is sent directly.
  const sleep = (fade: number) =>
    app.evaluate(({ BrowserWindow }, f) => {
      const w = BrowserWindow.getAllWindows().find((x) =>
        x.webContents.getURL().includes('/engine/'),
      );
      w?.webContents.send('nusic:event', 'player.sleep', { fade: f });
    }, fade);
  await playAll(ui, [id('seek.flac')]);
  try {
    await expect.poll(async () => (await engineState(engine)).paused).toBe(false);
    await sleep(1);
    await expect.poll(async () => (await engineState(engine)).sleepGain).toBeLessThan(0.6);
    await expect.poll(async () => (await engineState(engine)).paused).toBe(true);
    await expect.poll(async () => (await engineState(engine)).sleepGain).toBe(1);

    await run(ui, 'playback.play', {});
    await expect.poll(async () => (await engineState(engine)).paused).toBe(false);
    await sleep(2);
    await expect.poll(async () => (await engineState(engine)).sleepGain).toBeLessThan(0.9);
    await run(ui, 'player.seek', { to: 30 });
    await expect.poll(async () => (await engineState(engine)).sleepGain).toBeGreaterThan(0.99);
    await engine.waitForTimeout(2_500);
    expect((await engineState(engine)).paused).toBe(false);
  } finally {
    await quiet(ui, engine);
  }
});

test('over the buffer cap a gapless join falls back to a short crossfade', async () => {
  const [a, b] = [id('gapless-1.wav'), id('gapless-2.wav')];
  await setting(ui, 'playback.bufferCapMb', 0);
  try {
    await playAll(ui, [a, b]);
    await expect.poll(async () => (await engineState(engine)).trackId, { timeout: 6_000 }).toBe(b);
    const s = await engineState(engine);
    expect(s).toMatchObject({ deck: 'element', buffers: [] });
    const fallback = s.joins.findLast((j) => j.trackId === b);
    expect(fallback?.kind).toBe('fallback');
    // 0.3 s (ADR-223), less what a late join timer cost: it never runs past the end (as above).
    expect(fallback?.fade).toBeGreaterThan(0.25);
    expect(fallback?.fade).toBeLessThanOrEqual(0.3);
  } finally {
    await setting(ui, 'playback.bufferCapMb', 300);
    await quiet(ui, engine);
  }
});

test('decoded buffers stay under the cap across a 20-track album run', async () => {
  test.setTimeout(150_000);
  // Twenty 3 s tracks of one album; a 3 MB cap holds two of them decoded but not three.
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-run-'));
  const files = Array.from({ length: 20 }, (_, i) => `${String(i + 1).padStart(2, '0')}.wav`);
  for (const f of files) copyFileSync(join(fixtureDir, 'gapless-1.wav'), join(dir, f));
  const runApp = await launch({ env: { NUSIC_FIXTURE_DIR: dir } });
  try {
    const runUi = await uiWindow(runApp);
    const runEngine = await engineWindow(runApp);
    await seed(
      runApp,
      dir,
      files.map((file, i) => ({ file, album: [1, i + 1] })),
    );
    await setting(runUi, 'playback.bufferCapMb', 3);
    const ids = files.map(idIn(dir));
    await playAll(runUi, ids);
    const seen: { bytes: number; buffers: number }[] = [];
    await expect
      .poll(
        async () => {
          const s = await engineState(runEngine);
          seen.push({ bytes: s.bytes, buffers: s.buffers.length });
          return s.joins.length;
        },
        { timeout: 120_000, intervals: [250] },
      )
      .toBe(19);
    const s = await engineState(runEngine);
    test.info().annotations.push({
      type: 'decoded memory',
      description: `peak ${String(s.peakBytes)} bytes; samples ${String(seen.length)}`,
    });
    expect(s.joins.map((j) => j.kind)).toEqual(Array(19).fill('gapless'));
    expect(s.handoffs).toHaveLength(1);
    expect(s.peakBytes).toBeLessThanOrEqual(3e6);
    expect(Math.max(...seen.map((x) => x.bytes))).toBeLessThanOrEqual(3e6);
    expect(Math.max(...seen.map((x) => x.buffers))).toBeLessThanOrEqual(2);
  } finally {
    await runApp.close();
  }
});

test('a file far longer than its header says is never decoded, and plays on the element', async () => {
  // A mix joined after its first part keeps that part's Xing header (ADR-590): the library reads
  // 3 s, and decodeAudioData would decode six minutes to the end. It is the next track of a run.
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-stale-'));
  const fixture = (f: string): Buffer => readFileSync(join(fixtureDir, f));
  copyFileSync(join(fixtureDir, 'gapless-1.mp3'), join(dir, '01.mp3'));
  const body = fixture('seek-vbr-noxing.mp3');
  writeFileSync(join(dir, '02.mp3'), Buffer.concat([fixture('gapless-2.mp3'), body, body]));
  const runApp = await launch({ env: { NUSIC_FIXTURE_DIR: dir } });
  try {
    const runUi = await uiWindow(runApp);
    const runEngine = await engineWindow(runApp);
    await seed(runApp, dir, [
      { file: '01.mp3', album: [1, 1] },
      { file: '02.mp3', album: [1, 2] },
    ]);
    const [a, b] = ['01.mp3', '02.mp3'].map(idIn(dir)) as [number, number];
    await playAll(runUi, [a, b]);
    const held: number[] = [];
    await expect
      .poll(
        async () => {
          const s = await engineState(runEngine);
          held.push(...s.buffers);
          return s.trackId;
        },
        { timeout: 10_000, intervals: [100] },
      )
      .toBe(b);
    const s = await engineState(runEngine);
    expect(held).not.toContain(b);
    // Only the first track's 3 s were ever decoded (1.2 MB), not six minutes (140 MB).
    expect(s.peakBytes).toBeLessThan(3e6);
    expect(s.joins.findLast((j) => j.trackId === b)?.kind).toBe('fallback');
    expect(s).toMatchObject({ deck: 'element', paused: false });
  } finally {
    await runApp.close();
  }
});

test('a track a crashed engine was decoding is not decoded again by the next engine', async () => {
  // A decode that runs the engine out of memory kills it; main makes a new one and resumes. The
  // track in flight is in the origin's storage, which outlives the process (ADR-590).
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-crashed-'));
  for (const f of ['01.wav', '02.wav'])
    copyFileSync(join(fixtureDir, 'gapless-1.wav'), join(dir, f));
  const runApp = await launch({ env: { NUSIC_FIXTURE_DIR: dir } });
  try {
    const runUi = await uiWindow(runApp);
    const first = await engineWindow(runApp);
    await seed(runApp, dir, [
      { file: '01.wav', album: [1, 1] },
      { file: '02.wav', album: [1, 2] },
    ]);
    const [a, b] = ['01.wav', '02.wav'].map(idIn(dir)) as [number, number];
    await first.evaluate((id) => {
      localStorage.setItem('engine.decoding', JSON.stringify([id]));
    }, b);
    const replacement = runApp.waitForEvent('window');
    await runApp.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/engine/'));
      if (wc) process.kill(wc.getOSProcessId(), 'SIGKILL');
    });
    const runEngine = await replacement;
    await runEngine.waitForURL(/\/engine\//);
    await runEngine.waitForLoadState('load');
    expect(await runEngine.evaluate(() => localStorage.getItem('engine.decoding'))).toBeNull();
    await playAll(runUi, [a, b]);
    const held: number[] = [];
    await expect
      .poll(
        async () => {
          const s = await engineState(runEngine);
          held.push(...s.buffers);
          return s.trackId;
        },
        { timeout: 10_000, intervals: [100] },
      )
      .toBe(b);
    const s = await engineState(runEngine);
    // Neither is decoded: without the second, the run has no gapless join to make.
    expect(held).toEqual([]);
    expect(s.joins.findLast((j) => j.trackId === b)?.kind).toBe('fallback');
    expect(s).toMatchObject({ deck: 'element', paused: false });
  } finally {
    await runApp.close();
  }
});
