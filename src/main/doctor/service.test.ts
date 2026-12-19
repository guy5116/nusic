// The Library Doctor (phase-4 §4.8) against real files, the real scanner and the prober run in
// this process: each check finds what it should, every fix changes exactly what its preview
// said, and Undo puts it back (data-model.md §Undo).
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { id3v24 } from '../../../scripts/lib/id3';
import { sine, wav } from '../../../scripts/lib/wav';
import { testFfmpegDir } from '../../../tests/fixtures/fake-tools/install';
import type { CheckId } from '../../shared/doctor';
import type { EventPayload } from '../../shared/ipc/contract';
import { ok } from '../../shared/result';
import type { ScanJob } from '../../shared/scanner-protocol';
import { probeFile, runProbeJob, type ProbeJob } from '../../utility/probe-core';
import { runJob } from '../../utility/scan-core';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { Covers } from '../library/covers';
import { createRemoval } from '../library/removal';
import { LibraryRepo } from '../library/repo';
import { Roots } from '../library/roots';
import { Scanner } from '../library/scan';
import { registerUndo, UndoLog } from '../library/undo';
import { createChecks, fromFileName } from './checks';
import { createProber, type ProberChild } from './prober';
import { createDoctor } from './service';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');
const ffmpegDir = testFfmpegDir();
const exe = join(ffmpegDir ?? '', process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg');

/** vi.waitFor's 1 s default is too short on a loaded Windows runner (service.test.ts in downloads). */
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });

/** A utility run in this process, its messages cloned as the real channel would. */
function child<J>(run: (job: J, post: (m: unknown) => void) => Promise<void>, done?: unknown) {
  const ee = new EventEmitter();
  return {
    postMessage: (job: J) => {
      void run(structuredClone(job), (m) => {
        const copy = structuredClone(m);
        setImmediate(() => ee.emit('message', copy));
      }).then(() => {
        if (done) setImmediate(() => ee.emit('message', done));
      });
    },
    on: (event: string, listener: (arg: never) => void) =>
      ee.on(event, listener as (a: unknown) => void),
    kill: () => true,
  };
}

/** The MP3 frames of a fixture, without its tags. */
async function frames(file: string): Promise<Buffer> {
  const r = await probeFile({ id: 1, path: join(audio, file), within: audio }, false);
  if (!r.ok || !r.mp3) throw new Error(file);
  return readFileSync(join(audio, file)).subarray(r.mp3.at, r.end);
}

async function setup(o: { answer?: boolean; prober?: () => ProberChild } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-doctor-')));
  const lib = join(dir, 'Library');
  const trash = join(dir, 'Trash');
  for (const d of ['A', 'B', 'C', 'D', 'E', 'F']) mkdirSync(join(lib, d), { recursive: true });
  mkdirSync(trash);
  copyFileSync(join(audio, 'sine.flac'), join(lib, 'A/one.flac'));
  copyFileSync(join(audio, 'sine.flac'), join(lib, 'B/one copy.flac'));
  copyFileSync(join(audio, 'sine-vbr-noxing.mp3'), join(lib, 'C/noxing.mp3'));
  const same = { title: 'Same Song', artist: 'Same Artist', album: 'Split' };
  writeFileSync(
    join(lib, 'D/same 1.mp3'),
    Buffer.concat([id3v24({ ...same, albumArtist: 'Same Artist' }), await frames('sine-cbr.mp3')]),
  );
  writeFileSync(
    join(lib, 'D/same 2.mp3'),
    Buffer.concat([
      id3v24({ ...same, albumArtist: 'Other Name' }),
      await frames('sine-vbr-xing.mp3'),
    ]),
  );
  writeFileSync(
    join(lib, 'E/02 - Tagless Artist - Tagless Song.wav'),
    wav(sine(330, 2, 44_100, 2, 0.1), 44_100, 2),
  );
  copyFileSync(join(audio, 'sine.opus'), join(lib, 'F/gone.opus'));

  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  const roots = new Roots(sqlite);
  const root = await roots.add(lib, 'managed', 1);
  if (!root.ok) throw new Error('root');
  const scanner = new Scanner({
    sqlite,
    repo: new LibraryRepo(sqlite),
    spawn: () => child<ScanJob>(runJob),
    rootPath: (id) => roots.get(id)?.path ?? null,
    onProgress: () => undefined,
    onChanged: () => undefined,
    covers: new Covers({
      sqlite,
      dir: join(dir, 'covers'),
      decode: () => new Promise(() => undefined),
      onChanged: () => undefined,
    }),
    backoffMs: 1,
  });
  const scan = (): Promise<unknown> => scanner.enqueue(root.value.id);
  await scan();
  rmSync(join(lib, 'F/gone.opus'));
  await scan();

  const notices: EventPayload<'app.notice'>[] = [];
  const asked: string[] = [];
  const undoLog = new UndoLog(sqlite, Date.now);
  const analyze = vi.fn();
  const checks = createChecks(sqlite);
  const confirm = (q: { detail: string }): Promise<boolean> => {
    asked.push(q.detail);
    return Promise.resolve(o.answer ?? true);
  };
  const removal = createRemoval({
    sqlite,
    repo: new LibraryRepo(sqlite),
    undoLog,
    ask: async (q) => ({ yes: await confirm(q), checked: false }),
    trash: (path) => {
      renameSync(path, join(trash, basename(path)));
      return Promise.resolve();
    },
    notify: (n) => notices.push(n),
    changed: () => undefined,
    rescan: () => undefined,
  });
  const doctor = createDoctor({
    sqlite,
    checks: {
      summary: () => Promise.resolve(checks.summary()),
      findings: (check) => Promise.resolve(checks.findings(check)),
    },
    removal,
    prober: createProber(o.prober ?? (() => child<ProbeJob>(runProbeJob, { done: true }))),
    undoLog,
    tools: { resolve: () => Promise.resolve(ok(exe)) },
    userData: join(dir, 'userData'),
    confirm,
    notify: (n) => notices.push(n),
    rescan: scan,
    analyze,
    changed: () => undefined,
  });
  registerUndo(undoLog, (n) => notices.push(n), {
    ...removal.undo,
    ...doctor.undo,
    playlist_edit: () => undefined,
    playlist_delete: () => undefined,
    tag_edit: () => undefined,
    file_move: () => undefined,
    review: () => undefined,
    history_import: () => undefined,
  });
  doctor.check();
  await waitFor(() => {
    expect(doctor.probing()).toBe(false);
  });
  const id = (rel: string): number =>
    sqlite.prepare('SELECT id FROM tracks WHERE rel_path = ?').pluck().get(rel) as number;
  const count = (check: CheckId): number =>
    checks.summary().counts.find((c) => c.id === check)?.count ?? -1;
  const undo = async (): Promise<void> => {
    const entry = notices.findLast((n) => n.undo !== undefined)?.undo;
    await dispatch('edit.undo', { entry }, 'menu');
  };
  return { dir, lib, trash, sqlite, doctor, checks, notices, asked, analyze, id, count, undo };
}

describe('the checks', () => {
  it('finds each kind of problem in a library that has one of each', async () => {
    const env = await setup();
    const { id } = env;
    expect(env.count('missing')).toBe(1);
    expect(env.checks.findings('missing').findings[0]?.songs[0]?.where).toBe('Library/F/gone.opus');

    // Same audio, other tags or none: one group, the copy to keep first.
    const [dup] = env.checks.findings('duplicates').findings;
    expect(dup?.songs.map((s) => s.id).sort()).toEqual(
      [id('A/one.flac'), id('B/one copy.flac')].sort(),
    );
    // Same title, artist and length but other audio: likely duplicates, and a split album.
    const [like] = env.checks.findings('similar').findings;
    expect(like?.songs.map((s) => s.id).sort()).toEqual(
      [id('D/same 1.mp3'), id('D/same 2.mp3')].sort(),
    );
    const [split] = env.checks.findings('albumArtist').findings;
    expect(split?.choices.sort()).toEqual(['Other Name', 'Same Artist']);
    expect(split?.songs).toHaveLength(2);

    const seek = env.checks.findings('seekHeader').findings;
    expect(seek.map((f) => f.songs[0]?.id)).toEqual([id('C/noxing.mp3')]);
    const [untagged] = env.checks.findings('untagged').findings;
    // A WAV takes no tags: listed, with no fix to offer.
    expect(untagged?.songs.map((s) => [s.id, s.taggable])).toEqual([
      [id('E/02 - Tagless Artist - Tagless Song.wav'), false],
    ]);
    expect(untagged?.edits).toEqual([]);
    // Nothing measured yet; nothing changed on disk by looking.
    expect(env.count('clipping')).toBe(0);
    expect(env.count('transcode')).toBe(0);
    expect(env.notices).toEqual([]);
  });

  it('finds clipping and transcodes from the analyzer, and a better cover for a small one', async () => {
    const env = await setup();
    const { sqlite, id } = env;
    const set = sqlite.prepare(
      'UPDATE tracks SET clip_count = ?, hf_db = ?, bitrate = ?, duration_ms = 60000 WHERE id = ?',
    );
    set.run(5000, -85, 320_000, id('D/same 1.mp3')); // loud and cut off
    set.run(30, -30, 320_000, id('D/same 2.mp3')); // a hot master, full band
    set.run(0, -90, 128_000, id('C/noxing.mp3')); // low bitrate: a cutoff is expected
    expect(env.checks.findings('clipping').findings.map((f) => [f.songs[0]?.id, f.value])).toEqual([
      [id('D/same 1.mp3'), 5000],
    ]);
    expect(env.checks.findings('transcode').findings.map((f) => f.songs[0]?.id)).toEqual([
      id('D/same 1.mp3'),
    ]);

    // The album's cover is 300 px; another of its songs has a 1200 px one.
    const small = sqlite
      .prepare('SELECT cover_hash FROM tracks WHERE id = ?')
      .pluck()
      .get(id('A/one.flac')) as string;
    const big = 'b'.repeat(64);
    sqlite.prepare(`UPDATE covers SET state = 'ready', width = 300, height = 300`).run();
    sqlite
      .prepare(
        `INSERT INTO covers (hash, mime, bytes, state, width, height)
        VALUES (?, 'image/png', 1, 'ready', 1200, 1200)`,
      )
      .run(big);
    sqlite.prepare('UPDATE tracks SET cover_hash = ? WHERE id = ?').run(big, id('C/noxing.mp3'));
    const fixtures = env.checks
      .findings('art')
      .findings.find((f) => f.songs[0]?.album === 'Fixtures');
    expect(fixtures?.value).toBe(300);
    expect(small).toMatch(/^[0-9a-f]{64}$/);
    // Both songs are track 1 of disc 1: their order is their IDs', which follow the scan.
    expect(fixtures?.edits.map((e) => `${String(e.trackId)} ${String(e.cover)}`).sort()).toEqual(
      [`${String(id('A/one.flac'))} ${big}`, `${String(id('B/one copy.flac'))} ${big}`].sort(),
    );
  });

  it('reads artist and title from a file name only when it names both', () => {
    expect(fromFileName('x/03 - Ann - Song - Live.mp3')).toEqual({
      artist: 'Ann',
      title: 'Song - Live',
    });
    expect(fromFileName('Ann_Lee - My_Song.flac')).toEqual({ artist: 'Ann Lee', title: 'My Song' });
    expect(fromFileName('x/07 Just a title.mp3')).toBeNull();
  });
});

describe('the fixes', () => {
  it('moves a duplicate to the trash after asking, keeps the chosen copy in its playlists, and undoes', async () => {
    const env = await setup();
    const { sqlite, doctor, id, lib } = env;
    const gone = id('A/one.flac');
    const keep = id('B/one copy.flac');
    const list = Number(
      sqlite.prepare(`INSERT INTO playlists (name, kind) VALUES ('Mix', 'manual')`).run()
        .lastInsertRowid,
    );
    const item = sqlite.prepare(
      'INSERT INTO playlist_items (playlist_id, track_id, position) VALUES (?, ?, ?)',
    );
    const one = Number(item.run(list, gone, 1).lastInsertRowid);
    const two = Number(item.run(list, keep, 2).lastInsertRowid);
    const trackOf = (i: number): unknown =>
      sqlite.prepare('SELECT track_id FROM playlist_items WHERE id = ?').pluck().get(i);

    await doctor.trash([{ trackId: gone, keep }]);
    expect(env.asked[0]).toContain('A/one.flac');
    expect(existsSync(join(lib, 'A/one.flac'))).toBe(false);
    expect(readdirSync(env.trash)).toEqual(['one.flac']);
    expect(id('A/one.flac')).toBeUndefined();
    expect([trackOf(one), trackOf(two)]).toEqual([keep, keep]);
    expect(env.count('duplicates')).toBe(0);
    expect(env.count('missing')).toBe(1); // only the one that was gone before

    await env.undo();
    expect(id('A/one.flac')).toBe(gone);
    expect([trackOf(one), trackOf(two)]).toEqual([gone, keep]);
    // Its file is still in the trash: the song is back, as missing until the file is.
    expect(env.count('missing')).toBe(2);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.trash');
  });

  it('changes nothing when the trash confirmation is answered No', async () => {
    const env = await setup({ answer: false });
    await env.doctor.trash([{ trackId: env.id('A/one.flac'), keep: null }]);
    expect(existsSync(join(env.lib, 'A/one.flac'))).toBe(true);
    expect(env.id('A/one.flac')).toBeTypeOf('number');
  });

  it('removes a missing song, leaves a ghost in its playlist and its plays, and undoes', async () => {
    const env = await setup();
    const { sqlite, doctor, id } = env;
    const gone = id('F/gone.opus');
    const list = Number(
      sqlite.prepare(`INSERT INTO playlists (name, kind) VALUES ('Mix', 'manual')`).run()
        .lastInsertRowid,
    );
    sqlite
      .prepare('INSERT INTO playlist_items (playlist_id, track_id, position) VALUES (?, ?, 1)')
      .run(list, gone);
    sqlite
      .prepare(
        `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened,
        completed, skipped) VALUES (?, '{}', 1, 1000, 1, 0)`,
      )
      .run(gone);
    sqlite.prepare('UPDATE tracks SET play_count = 1 WHERE id = ?').run(gone);
    const row = (): unknown =>
      sqlite.prepare('SELECT track_id, ghost_reason, ghost_json FROM playlist_items').get();
    const fts = (): unknown =>
      sqlite.prepare(`SELECT rowid FROM tracks_fts WHERE tracks_fts MATCH 'sine'`).pluck().all();
    const before = fts();
    expect(before).toContain(gone);

    expect(await doctor.remove([id('A/one.flac')])).toMatchObject({ ok: false }); // not missing
    expect(await doctor.remove([gone])).toEqual(ok({}));
    expect(id('F/gone.opus')).toBeUndefined();
    expect(row()).toMatchObject({ track_id: null, ghost_reason: 'removed' });
    expect(JSON.parse((row() as { ghost_json: string }).ghost_json)).toMatchObject({
      title: 'Sine sine.opus',
      artists: ['Nusic Test Tones'],
      album: 'Fixtures',
    });
    expect(sqlite.prepare('SELECT track_id FROM plays').pluck().get()).toBeNull();
    expect(fts()).not.toContain(gone);
    expect(env.count('missing')).toBe(0);

    await env.undo();
    expect(id('F/gone.opus')).toBe(gone);
    expect(row()).toEqual({ track_id: gone, ghost_reason: null, ghost_json: null });
    expect(sqlite.prepare('SELECT track_id FROM plays').pluck().get()).toBe(gone);
    expect(sqlite.prepare('SELECT play_count FROM tracks WHERE id = ?').pluck().get(gone)).toBe(1);
    expect(fts()).toEqual(before);
    expect(env.count('missing')).toBe(1);
  });

  it('sets findings aside and brings them back with undo', async () => {
    const env = await setup();
    const keys = env.checks.findings('missing').findings.map((f) => f.key);
    env.doctor.ignore('missing', keys);
    expect(env.count('missing')).toBe(0);
    expect(env.checks.summary().ignored).toBe(1);
    await env.undo();
    expect(env.count('missing')).toBe(1);
    env.doctor.ignore('missing', keys);
    env.doctor.unignore();
    expect(env.count('missing')).toBe(1);
  });

  it('measures older songs again when asked', async () => {
    const env = await setup();
    env.sqlite.prepare('UPDATE tracks SET analyzed_mtime = mtime_ms').run();
    expect(env.checks.summary().unmeasured).toBeGreaterThan(0);
    env.doctor.measure();
    expect(env.checks.summary().unmeasured).toBe(0);
    expect(env.analyze).toHaveBeenCalled();
  });
});

describe.runIf(ffmpegDir)('the seek-header fix', () => {
  it('adds a header without touching the audio or tags, and undo takes it out byte for byte', async () => {
    const env = await setup();
    const file = join(env.lib, 'C/noxing.mp3');
    const bytes = readFileSync(file);
    const track = env.id('C/noxing.mp3');
    expect(await env.doctor.remux([track])).toEqual(ok({}));
    const after = await probeFile({ id: 1, path: file, within: env.lib }, true);
    const before = await probeFile(
      { id: 1, path: join(audio, 'sine-vbr-noxing.mp3'), within: audio },
      true,
    );
    expect(after).toMatchObject({ ok: true, mp3: { header: 'xing' } });
    expect(after.ok && before.ok && after.hash === before.hash).toBe(true);
    expect(env.count('seekHeader')).toBe(0);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.doctor.remuxed');
    // The work file is gone.
    expect(readdirSync(join(env.dir, 'userData/doctor'))).toEqual([]);

    await env.undo();
    expect(readFileSync(file).equals(bytes)).toBe(true);
    expect(env.count('seekHeader')).toBe(1);
  });

  it('keeps the undo of a file the prober changed just before it died (ADR-466)', async () => {
    // The first real splice changes the file, then the prober dies before main hears of it.
    let died = false;
    const dies = (): ProberChild => {
      const ee = new EventEmitter();
      return {
        postMessage: (job: ProbeJob) => {
          const dying = !died && 'splice' in job && job.splice.some((f) => f.dry !== true);
          died ||= dying;
          void runProbeJob(structuredClone(job), (m) => {
            const copy = structuredClone(m);
            setImmediate(() => (dying ? ee.emit('exit', 9) : ee.emit('message', copy)));
          }).then(() => setImmediate(() => ee.emit('message', { done: true })));
        },
        on: (event: string, listener: (arg: never) => void) =>
          ee.on(event, listener as (a: unknown) => void),
        kill: () => true,
      };
    };
    const env = await setup({ prober: dies });
    const file = join(env.lib, 'C/noxing.mp3');
    const bytes = readFileSync(file);
    await env.doctor.remux([env.id('C/noxing.mp3')]);
    expect(died).toBe(true);
    expect(readFileSync(file).equals(bytes)).toBe(false);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.doctor.remuxFailed');
    // Its undo was saved before the splice, so undo still takes the header out.
    await env.undo();
    expect(readFileSync(file).equals(bytes)).toBe(true);
  });

  // S3-5: a prober that dies part-way answered only the files before the one it was on.
  it('saves only the files a stopped prober answered, and reads the rest again', async () => {
    let spawned = 0;
    const stopsAfterThree = (): ProberChild => {
      const first = spawned++ === 0;
      const ee = new EventEmitter();
      return {
        postMessage: (job: ProbeJob) => {
          let sent = 0;
          void runProbeJob(structuredClone(job), (m) => {
            const copy = structuredClone(m);
            if (first && ++sent > 3) return;
            setImmediate(() => ee.emit('message', copy));
          }).then(() =>
            setImmediate(() => (first ? ee.emit('exit', 9) : ee.emit('message', { done: true }))),
          );
        },
        on: (event: string, listener: (arg: never) => void) =>
          ee.on(event, listener as (a: unknown) => void),
        kill: () => true,
      };
    };
    const env = await setup({ prober: stopsAfterThree });
    const rows = env.sqlite
      .prepare(
        `SELECT audio_hash AS hash, probed_mtime = mtime_ms AS probed FROM tracks
         WHERE missing_since IS NULL ORDER BY id`,
      )
      .all() as { hash: string | null; probed: number }[];
    expect(rows).toHaveLength(6);
    expect(spawned).toBe(2);
    // Every file was read: the one in flight is set aside, the rest by a fresh prober.
    expect(rows.every((r) => r.probed === 1)).toBe(true);
    expect(rows.map((r) => r.hash !== null)).toEqual([true, true, true, false, true, true]);
  });

  it('draws a spectrogram once and serves it from the cache', async () => {
    const env = await setup();
    const track = env.id('A/one.flac');
    const s = await env.doctor.spectrum(track);
    expect(s?.sampleRate).toBe(44_100);
    const target = env.doctor.resolveSpectrum(s?.id ?? '');
    const png = readFileSync(target?.path ?? '');
    expect(png.subarray(1, 4).toString('latin1')).toBe('PNG');
    expect(await env.doctor.spectrum(track)).toEqual(s);
    expect(env.doctor.resolveSpectrum('../x')).toBeNull();
  });
});
