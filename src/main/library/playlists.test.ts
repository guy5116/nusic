// Playlists on real SQLite (testing.md §2): fractional positions and rebalancing (property tests,
// testing.md §2 "position rebalancing"), snapshots and the undo log, and the commands.
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import fc from 'fast-check';
import { beforeEach, describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import type { EventPayload } from '../../shared/ipc/contract';
import type { SmartRules } from '../../shared/smart';
import { dispatch } from '../commands/dispatcher';
import { jspfList } from '../import/formats';
import { openDatabase } from '../db/database';
import { readsHere } from '../db/reader';
import { Browse } from './browse';
import { createPlaylists, seedBuiltins, type PlaylistDeps } from './playlist-service';
import { MIN_GAP, PlaylistRepo, positionsBetween } from './playlists';
import { LibraryRepo } from './repo';
import { registerUndo, UNDO_MAX, UNDO_TTL_MS, UndoLog } from './undo';

const ROOT = join(tmpdir(), 'nusic-playlists-root');

/** A database with a root and `n` tracks; returns it and the track IDs. */
function open(n = 12): { db: Database.Database; tracks: number[] } {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-playlists-'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(ROOT);
  new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(n)).slice(0, n), 1);
  const tracks = db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
  return { db, tracks };
}

const trackOrder = (repo: PlaylistRepo, id: number): (number | null)[] =>
  repo.get(id)?.trackIds ?? [];
const items = (repo: PlaylistRepo, id: number): number[] => repo.get(id)?.itemIds ?? [];

describe('positionsBetween', () => {
  it('fills an empty list, appends, prepends and splits a gap', () => {
    expect(positionsBetween(null, null, 3)).toEqual([1, 2, 3]);
    expect(positionsBetween(5, null, 2)).toEqual([6, 7]);
    expect(positionsBetween(null, 5, 2)).toEqual([3, 4]);
    expect(positionsBetween(1, 2, 3)).toEqual([1.25, 1.5, 1.75]);
    expect(positionsBetween(1, 1 + MIN_GAP, 1)).toBeNull();
  });

  it('places k increasing positions strictly inside the gap, or says the gap is too small', () => {
    fc.assert(
      fc.property(
        fc.double({ min: -1e6, max: 1e6, noNaN: true }),
        fc.double({ min: 0, max: 10, noNaN: true }),
        fc.integer({ min: 1, max: 50 }),
        (lo, gap, k) => {
          const hi = lo + gap;
          const out = positionsBetween(lo, hi, k);
          if (out === null) return gap / (k + 1) < MIN_GAP;
          return out.every(
            (p, i) => p > lo && p < hi && (i === 0 || p > (out[i - 1] ?? -Infinity)),
          );
        },
      ),
    );
  });
});

describe('PlaylistRepo', () => {
  let db: Database.Database;
  let tracks: number[];
  let repo: PlaylistRepo;
  let clock: number;
  beforeEach(() => {
    ({ db, tracks } = open());
    clock = 1_000_000;
    repo = new PlaylistRepo(db, () => clock);
  });
  const t = (i: number): number => tracks[i] ?? 0;

  it('creates playlists at the end of the sidebar; the same track may appear twice', () => {
    const a = repo.create('A', [t(0), t(1), t(0)]);
    const b = repo.create('B');
    expect(repo.list()).toEqual([
      { id: a, name: 'A', kind: 'manual', count: 3, updatedAt: clock },
      { id: b, name: 'B', kind: 'manual', count: 0, updatedAt: clock },
    ]);
    const detail = repo.get(a);
    expect(detail?.trackIds).toEqual([t(0), t(1), t(0)]);
    expect(new Set(detail?.itemIds).size).toBe(3);
    expect(detail?.durationMs).toBeGreaterThan(0);
    expect(repo.get(9999)).toBeNull();
  });

  it('adds at the end or at a drop line, and moves items before or after another', () => {
    const p = repo.create('P', [t(0), t(1), t(2)]);
    const [i0, i1, i2] = items(repo, p);
    expect(repo.add(p, [t(3)])).toBe(1);
    expect(repo.add(p, [t(4), t(5)], { itemId: i1 ?? 0, position: 'before' })).toBe(2);
    expect(trackOrder(repo, p)).toEqual([t(0), t(4), t(5), t(1), t(2), t(3)]);
    expect(repo.move(p, [i2 ?? 0, i0 ?? 0], { itemId: i1 ?? 0, position: 'after' })).toBe(true);
    expect(trackOrder(repo, p)).toEqual([t(4), t(5), t(1), t(0), t(2), t(3)]);
    // Onto itself, or an item of another playlist: nothing happens.
    expect(repo.move(p, [i1 ?? 0], { itemId: i1 ?? 0, position: 'before' })).toBe(false);
    const other = repo.create('Other', [t(6)]);
    const [o0] = items(repo, other);
    expect(repo.move(p, [i1 ?? 0], { itemId: o0 ?? 0, position: 'before' })).toBe(false);
    // Unknown tracks are left out.
    expect(repo.add(p, [987_654])).toBe(0);
  });

  it('keeps the model order through any edits, renumbering when gaps run out', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.tuple(
            fc.constantFrom('add', 'insert', 'move', 'remove'),
            fc.nat(),
            fc.nat(),
            fc.boolean(),
          ),
          { maxLength: 40 },
        ),
        (ops) => {
          const p = repo.create('M', [t(0), t(1)]);
          let model = items(repo, p).map((id, i) => ({ id, track: t(i) }));
          for (const [op, a, b, before] of ops) {
            const target = model[a % Math.max(1, model.length)];
            const track = t(b % tracks.length);
            const position = before ? 'before' : 'after';
            if (op === 'add') repo.add(p, [track]);
            else if (op === 'insert' && target)
              repo.add(p, [track], { itemId: target.id, position });
            else if (op === 'remove' && target) repo.remove(p, [target.id]);
            else if (op === 'move' && target) {
              const mover = model[b % model.length];
              if (mover && mover.id !== target.id)
                repo.move(p, [mover.id], { itemId: target.id, position });
            }
            // The model: what each operation means.
            const ids = items(repo, p);
            const added = ids.filter((id) => !model.some((m) => m.id === id));
            if (op === 'add') model.push({ id: added[0] ?? 0, track });
            else if (op === 'insert' && target) {
              model.splice(model.indexOf(target) + (before ? 0 : 1), 0, {
                id: added[0] ?? 0,
                track,
              });
            } else if (op === 'remove' && target) model = model.filter((m) => m !== target);
            else if (op === 'move' && target) {
              const mover = model[b % model.length];
              if (mover && mover !== target) {
                model = model.filter((m) => m !== mover);
                model.splice(model.indexOf(target) + (before ? 0 : 1), 0, mover);
              }
            }
            expect(ids).toEqual(model.map((m) => m.id));
          }
          expect(trackOrder(repo, p)).toEqual(model.map((m) => m.track));
        },
      ),
      { numRuns: 60 },
    );
  });

  it('renumbers the playlist when an insert finds no room between neighbors', () => {
    const p = repo.create('Dense', [t(0), t(1)]);
    const [, last] = items(repo, p);
    // Each insert before the last item halves the gap: 1e-6 is reached after about 20.
    for (let i = 0; i < 30; i++) repo.add(p, [t(2)], { itemId: last ?? 0, position: 'before' });
    const positions = db
      .prepare('SELECT position FROM playlist_items WHERE playlist_id = ? ORDER BY position')
      .pluck()
      .all(p) as number[];
    expect(positions.length).toBe(32);
    for (let i = 1; i < positions.length; i++)
      expect((positions[i] ?? 0) - (positions[i - 1] ?? 0)).toBeGreaterThanOrEqual(MIN_GAP);
    expect(trackOrder(repo, p).at(-1)).toBe(t(1));
  });

  it('renames, duplicates next to the original and reorders the sidebar', () => {
    const a = repo.create('A', [t(0)]);
    const b = repo.create('B');
    expect(repo.rename(a, 'Road trip')).toBe(true);
    expect(repo.rename(999, 'x')).toBe(false);
    const copy = repo.duplicate(a, 'Road trip (copy)');
    expect(repo.list().map((x) => x.name)).toEqual(['Road trip', 'Road trip (copy)', 'B']);
    expect(trackOrder(repo, copy ?? 0)).toEqual([t(0)]);
    expect(repo.reorder(b, { id: a, position: 'before' })).toBe(true);
    expect(repo.list().map((x) => x.id)).toEqual([b, a, copy]);
    expect(repo.reorder(a, { id: a, position: 'after' })).toBe(false);
  });

  it('undoes adds, removals and moves one step at a time, newest first', () => {
    const p = repo.create('P', [t(0), t(1), t(1), t(2)]);
    const [i0, , i2] = items(repo, p);
    repo.add(p, [t(5)]);
    repo.remove(p, [i2 ?? 0]);
    repo.move(p, [i0 ?? 0], { itemId: i2 ?? 0, position: 'after' }); // gone: no change, no entry
    repo.move(p, [i0 ?? 0], { itemId: items(repo, p).at(-1) ?? 0, position: 'after' });
    expect(trackOrder(repo, p)).toEqual([t(1), t(2), t(5), t(0)]);
    const undo = (): void => {
      const e = repo.undoLog.pop();
      if (e === null || typeof e === 'string') throw new Error('no entry');
      expect(repo.undo(e)).toBe(p);
    };
    undo();
    expect(trackOrder(repo, p)).toEqual([t(0), t(1), t(2), t(5)]);
    undo();
    expect(trackOrder(repo, p)).toEqual([t(0), t(1), t(1), t(2), t(5)]);
    undo();
    expect(trackOrder(repo, p)).toEqual([t(0), t(1), t(1), t(2)]);
    expect(repo.undoLog.pop()).toBeNull();
    // Used snapshots are gone too.
    expect(db.prepare('SELECT count(*) FROM playlist_snapshots').pluck().get()).toBe(0);
  });

  it('undoes a delete with the same ID and items; an edit to a deleted playlist is gone', () => {
    const p = repo.create('Keep', [t(0), t(1), t(0)]);
    repo.reorder(repo.create('Other'), { id: p, position: 'before' });
    repo.remove(p, [items(repo, p)[0] ?? 0]);
    expect(repo.delete(p)).toBe(true);
    expect(repo.get(p)).toBeNull();
    const del = repo.undoLog.pop();
    if (del === null || typeof del === 'string') throw new Error('no entry');
    expect(repo.undo(del)).toBe(p);
    expect(repo.list().map((x) => x.name)).toEqual(['Other', 'Keep']);
    expect(trackOrder(repo, p)).toEqual([t(1), t(0)]);
    // The removal's snapshot went with the deleted playlist.
    const edit = repo.undoLog.pop();
    if (edit === null || typeof edit === 'string') throw new Error('no entry');
    expect(repo.undo(edit)).toBeNull();
  });

  it('a restored playlist takes a new ID when its old one was reused', () => {
    const p = repo.create('Last', [t(0)]);
    repo.delete(p);
    const reused = repo.create('Newer');
    expect(reused).toBe(p);
    const e = repo.undoLog.pop();
    if (e === null || typeof e === 'string') throw new Error('no entry');
    const back = repo.undo(e);
    expect(back).not.toBe(p);
    expect(repo.get(back ?? 0)?.name).toBe('Last');
  });

  it('keeps undo entries 30 days or 500 entries, whichever comes first', () => {
    const p = repo.create('P', [t(0)]);
    repo.add(p, [t(1)]);
    clock += UNDO_TTL_MS;
    expect(repo.undoLog.pop()).toBeNull();
    for (let i = 0; i < UNDO_MAX + 5; i++) repo.add(p, [t(2)]);
    expect(db.prepare('SELECT count(*) FROM undo_log').pluck().get()).toBe(UNDO_MAX);
    expect(db.prepare('SELECT count(*) FROM playlist_snapshots').pluck().get()).toBe(UNDO_MAX);
  });

  it('an item whose track is deleted stays as a ghost: listed, exported as missing, not played', () => {
    const p = repo.create('P', [t(0), t(1), t(2)]);
    db.prepare('DELETE FROM tracks WHERE id = ?').run(t(1));
    expect(trackOrder(repo, p)).toEqual([t(0), null, t(2)]);
    expect(new Browse(db).list({ kind: 'playlist', id: p })).toEqual([t(0), t(2)]);
    // A missing file's track is unavailable too, until the file is back.
    db.prepare('UPDATE tracks SET missing_since = 1 WHERE id = ?').run(t(2));
    expect(new Browse(db).list({ kind: 'playlist', id: p })).toEqual([t(0)]);
    expect(trackOrder(repo, p)).toEqual([t(0), null, null]);
    db.prepare('UPDATE tracks SET missing_since = NULL WHERE id = ?').run(t(2));
    const rows = repo.exportRows(p);
    expect(rows.map((r) => r.root)).toEqual([ROOT, null, ROOT]);
    // A snapshot taken now restores the ghost as a ghost.
    repo.add(p, [t(3)]);
    const e = repo.undoLog.pop();
    if (e === null || typeof e === 'string') throw new Error('no entry');
    repo.undo(e);
    expect(trackOrder(repo, p)).toEqual([t(0), null, t(2)]);
  });
});

describe('playlist commands', () => {
  let db: Database.Database;
  let tracks: number[];
  let notices: EventPayload<'app.notice'>[];
  let opened: string[];
  let answer: boolean;
  let saveTo: string | null;
  let upNext: number[];
  let changes: number;
  let service: ReturnType<typeof createPlaylists>;
  let deps: PlaylistDeps;

  beforeEach(() => {
    ({ db, tracks } = open());
    notices = [];
    opened = [];
    answer = true;
    saveTo = null;
    upNext = [];
    changes = 0;
    deps = {
      sqlite: db,
      reads: readsHere(db),
      upNext: () => upNext,
      confirm: () => Promise.resolve(answer),
      saveFile: () => Promise.resolve(saveTo),
      pickFolder: () => Promise.resolve(saveTo),
      notify: (n) => notices.push(n),
      onChanged: () => {
        changes++;
      },
      open: (v) => opened.push(v),
      now: () => Date.UTC(2026, 11, 16, 12), // noon: Dec 16 in most time zones
    };
    service = createPlaylists(deps);
    const undo = (e: Parameters<typeof service.undo>[0]): void => {
      service.undo(e);
    };
    registerUndo(new UndoLog(db, deps.now ?? Date.now), deps.notify, {
      playlist_edit: undo,
      playlist_delete: undo,
      tag_edit: () => undefined,
      file_move: () => undefined,
      library_remove: () => undefined,
      trash: () => undefined,
      doctor_ignore: () => undefined,
      remux: () => undefined,
      history_import: () => undefined,
      review: () => undefined,
    });
  });
  const run = (id: string, args: unknown) => dispatch(id, args, 'menu');
  const names = async (): Promise<string[]> => (await service.list()).map((p) => p.name);

  it('creates with a fresh name and opens the new playlist', async () => {
    expect(await run('playlist.create', {})).toEqual({ ok: true, value: {} });
    await run('playlist.create', {});
    await run('playlist.create', { name: '  Mine  ', trackIds: tracks.slice(0, 2) });
    expect(await names()).toEqual(['New playlist', 'New playlist 2', 'Mine']);
    expect(opened).toEqual((await service.list()).map((p) => `playlist/${String(p.id)}`));
    expect(await run('playlist.create', { name: '\n' })).toMatchObject({ ok: false });
    expect(await run('playlist.rename', { id: 999, name: 'x' })).toMatchObject({
      ok: false,
      error: { code: 'PLAYLIST_UNKNOWN' },
    });
  });

  it('saves Up Next as a playlist, dated when unnamed; an empty queue saves nothing', async () => {
    expect(await run('queue.saveAsPlaylist', {})).toMatchObject({ ok: false });
    upNext = [tracks[2] ?? 0, tracks[0] ?? 0, tracks[2] ?? 0];
    await run('queue.saveAsPlaylist', {});
    await run('queue.saveAsPlaylist', { name: 'Later' });
    expect(await names()).toEqual(['Up Next, Dec 16, 2026', 'Later']);
    expect((await service.get((await service.list())[0]?.id ?? 0))?.trackIds).toEqual(upNext);
    expect(notices.at(-1)).toMatchObject({
      messageKey: 'notice.playlist.saved',
      params: { name: 'Later', count: 3 },
    });
  });

  it('deletes only after the native confirmation, and undoes from the notice', async () => {
    await run('playlist.create', { name: 'Gone', trackIds: tracks.slice(0, 3) });
    const id = (await service.list())[0]?.id ?? 0;
    answer = false;
    await run('playlist.delete', { id });
    expect(await names()).toEqual(['Gone']);
    answer = true;
    await run('playlist.delete', { id });
    expect(await names()).toEqual([]);
    const deleted = notices.at(-1);
    expect(deleted).toMatchObject({ messageKey: 'notice.playlist.deleted' });
    expect(deleted?.undo).toBeGreaterThan(0);
    await run('edit.undo', { entry: deleted?.undo });
    expect((await service.get(id))?.trackIds).toEqual(tracks.slice(0, 3));
    expect(notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.done' });
    await run('edit.undo', {});
    expect(notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.nothing' });
  });

  it('adds, removes, moves and duplicates, telling the UI each time', async () => {
    await run('playlist.create', { name: 'P', trackIds: tracks.slice(0, 2) });
    const id = (await service.list())[0]?.id ?? 0;
    const before = changes;
    await run('playlist.add', { id, trackIds: [tracks[0] ?? 0] });
    const added = notices.at(-1);
    expect(added).toMatchObject({
      messageKey: 'notice.playlist.added',
      params: { name: 'P', count: 1 },
    });
    const [a, b, c] = (await service.get(id))?.itemIds ?? [];
    await run('playlist.move', { id, itemIds: [c], target: { itemId: a, position: 'before' } });
    // The notice's Undo no longer applies: the move came after it.
    await run('edit.undo', { entry: added?.undo });
    expect(notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.stale' });
    expect((await service.get(id))?.itemIds).toEqual([c, a, b]);
    await run('playlist.remove', { id, itemIds: [b] });
    expect((await service.get(id))?.trackIds).toEqual([tracks[0], tracks[0]]);
    await run('playlist.duplicate', { id });
    expect(await names()).toEqual(['P', 'P (copy)']);
    expect(changes - before).toBe(4);
  });

  it('smart playlists: saved and opened, fill from their rules, refuse edits, duplicate, delete and undo', async () => {
    const rules: SmartRules = {
      match: 'all',
      rules: [{ field: 'year', op: 'atLeast', value: 0 }],
      sort: { by: 'year', desc: false },
      limit: 3,
    };
    await run('playlist.saveSmart', { name: 'Three', rules });
    const id = (await service.list())[0]?.id ?? 0;
    expect(opened).toEqual([`playlist/${String(id)}`]);
    const smart = await service.get(id);
    expect(smart).toMatchObject({ kind: 'smart', count: 3, rules });
    expect(smart?.itemIds).toEqual(smart?.trackIds);
    // Songs can't be added, removed or moved by hand.
    expect(await run('playlist.add', { id, trackIds: [tracks[0] ?? 0] })).toMatchObject({
      ok: false,
      error: { code: 'PLAYLIST_SMART' },
    });
    expect(service.exists(id)).toBe(false); // nor by an import
    await run('playlist.remove', { id, itemIds: [smart?.itemIds[0] ?? 0] });
    expect((await service.get(id))?.trackIds).toEqual(smart?.trackIds);
    expect(db.prepare('SELECT count(*) FROM playlist_items').pluck().get()).toBe(0);
    // Edited in place; a duplicate keeps the rules.
    await run('playlist.saveSmart', { id, name: 'Five', rules: { ...rules, limit: 5 } });
    expect(await service.get(id)).toMatchObject({ name: 'Five', count: 5 });
    await run('playlist.duplicate', { id });
    const copy = (await service.list())[1];
    expect(copy).toMatchObject({ name: 'Five (copy)', kind: 'smart', count: 5 });
    // Delete and undo bring it back whole.
    await run('playlist.delete', { id });
    await run('edit.undo', {});
    expect(await service.get(id)).toMatchObject({ kind: 'smart', count: 5, rules: { limit: 5 } });
    // A manual playlist is not made smart, and preview counts without saving.
    await run('playlist.create', { name: 'Plain' });
    const plain = (await service.list()).find((p) => p.name === 'Plain')?.id ?? 0;
    expect(await run('playlist.saveSmart', { id: plain, name: 'x', rules })).toMatchObject({
      ok: false,
    });
    expect(await service.preview({ ...rules, limit: null })).toBe(tracks.length);
  });

  it('runs smart rules on the reader’s connection, never on main’s (ADR-465)', async () => {
    // A read-only connection stands in for the worker's.
    const worker = new Database(db.name, { readonly: true, fileMustExist: true });
    service = createPlaylists({ ...deps, reads: readsHere(worker) });
    const rules: SmartRules = {
      match: 'all',
      rules: [{ field: 'title', op: 'contains', value: 'e' }],
      sort: { by: 'title', desc: false },
      limit: null,
    };
    await run('playlist.saveSmart', { name: 'Words', rules });
    const id = (await service.list())[0]?.id ?? 0;
    expect((await service.get(id))?.count).toBeGreaterThan(0);
    expect(await service.preview(rules)).toBeGreaterThan(0);
    saveTo = join(mkdtempSync(join(tmpdir(), 'nusic-smart-main-')), 'words.m3u8');
    await run('playlist.export', { id });
    expect(readFileSync(saveTo, 'utf8')).toMatch(/^#EXTINF/m);
    await run('playlist.create', {}); // a fresh name reads every playlist's name
    // A text rule needs `nusic_fold` on the connection that runs it: main's never had it.
    expect(() => db.prepare('SELECT nusic_fold(1)').get()).toThrow(/no such function/);
  });

  it('opens a manual playlist on main, never queued behind the reader (ADR-465)', async () => {
    const busy = { ...readsHere(db), playlist: () => new Promise<never>(() => undefined) };
    service = createPlaylists({ ...deps, reads: busy });
    await run('playlist.create', {});
    const id = (await service.list())[0]?.id ?? 0;
    expect(service.smart(id)).toBe(false);
    expect((await service.get(id))?.kind).toBe('manual');
  });

  it('exports a smart playlist as its songs are now', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-smart-export-'));
    const rules: SmartRules = {
      match: 'all',
      rules: [],
      sort: { by: 'year', desc: false },
      limit: 2,
    };
    await run('playlist.saveSmart', { name: 'Two', rules });
    saveTo = join(dir, 'two.m3u8');
    await run('playlist.export', { id: (await service.list())[0]?.id ?? 0 });
    expect(readFileSync(saveTo, 'utf8').match(/^#EXTINF/gm)).toHaveLength(2);
  });

  it('seeds the built-in smart playlists once per library', async () => {
    seedBuiltins(db);
    expect((await service.list()).map((p) => [p.name, p.kind])).toEqual([
      ['Recently Added', 'smart'],
      ['Most Played', 'smart'],
      ['Never Played', 'smart'],
      ['Rediscover', 'smart'],
      ['Heavy Rotation', 'smart'],
    ]);
    db.prepare('DELETE FROM playlists').run();
    seedBuiltins(db);
    expect(await service.list()).toEqual([]);
  });

  it('names stay within the limit, however long the original', async () => {
    await run('playlist.create', { name: 'x'.repeat(200) });
    const id = (await service.list())[0]?.id ?? 0;
    await run('playlist.duplicate', { id });
    await run('playlist.duplicate', { id });
    // Each copy goes right after the original, so the newer copy comes first.
    const [, again, copy] = await names();
    expect(copy).toMatch(/ \(copy\)$/);
    expect(again).toMatch(/ \(copy\) 2$/);
    for (const n of await names()) expect(n.length).toBeLessThanOrEqual(200);
  });

  it('exports only to a playlist file name, and says so when it refuses', async () => {
    await run('playlist.create', { name: 'P', trackIds: tracks.slice(0, 1) });
    const id = (await service.list())[0]?.id ?? 0;
    const dir = mkdtempSync(join(tmpdir(), 'nusic-m3u-'));
    saveTo = join(dir, 'song.mp3');
    writeFileSync(saveTo, 'audio');
    expect(await run('playlist.export', { id })).toMatchObject({ ok: false });
    expect(readFileSync(saveTo, 'utf8')).toBe('audio');
    expect(notices.at(-1)).toMatchObject({
      level: 'error',
      messageKey: 'error.playlist.exportNotM3u',
    });
  });

  it('exports M3U8 next to the music with paths relative to the file', async () => {
    await run('playlist.create', { name: 'Trip/Mix', trackIds: tracks.slice(0, 2) });
    const id = (await service.list())[0]?.id ?? 0;
    await run('playlist.export', { id }); // cancelled: nothing written
    saveTo = join(mkdtempSync(join(tmpdir(), 'nusic-m3u-')), 'trip.m3u8');
    await run('playlist.export', { id });
    const text = readFileSync(saveTo, 'utf8');
    const paths = text.split('\n').filter((l) => l !== '' && !l.startsWith('#'));
    const rels = db
      .prepare('SELECT rel_path FROM tracks WHERE id IN (?, ?) ORDER BY id')
      .pluck()
      .all(tracks[0], tracks[1]) as string[];
    expect(text.startsWith('#EXTM3U\n#PLAYLIST:Trip/Mix\n#EXTINF:')).toBe(true);
    expect(paths).toHaveLength(2);
    for (const [i, p] of paths.entries()) {
      expect(p.startsWith('../')).toBe(true);
      expect(p.endsWith(rels[i] ?? '')).toBe(true);
    }
    expect(notices.at(-1)).toMatchObject({
      messageKey: 'notice.playlist.exported',
      params: { file: 'trip.m3u8', count: 2, skipped: 0 },
    });
  });

  it('exports JSPF that Import playlists reads back', async () => {
    await run('playlist.create', { name: 'Trip', trackIds: tracks.slice(0, 2) });
    const id = (await service.list())[0]?.id ?? 0;
    saveTo = join(mkdtempSync(join(tmpdir(), 'nusic-jspf-')), 'trip.m3u8');
    expect(await run('playlist.export', { id, format: 'jspf' })).toMatchObject({ ok: false });
    expect(notices.at(-1)).toMatchObject({ messageKey: 'error.playlist.exportNotJspf' });
    saveTo = saveTo.replace(/m3u8$/, 'jspf');
    await run('playlist.export', { id, format: 'jspf' });
    const read = jspfList(JSON.parse(readFileSync(saveTo, 'utf8')));
    const rels = db
      .prepare('SELECT rel_path FROM tracks WHERE id IN (?, ?) ORDER BY id')
      .pluck()
      .all(tracks[0], tracks[1]) as string[];
    expect(read?.name).toBe('Trip');
    expect(read?.items).toHaveLength(2);
    for (const [i, item] of (read?.items ?? []).entries())
      expect(item.location?.endsWith(rels[i] ?? '-')).toBe(true);
    expect(read?.items.every((i) => i.title !== '' && i.durationMs !== null)).toBe(true);
  });

  it('exports every playlist into a folder without writing over a file', async () => {
    await run('playlist.create', { name: 'A', trackIds: tracks.slice(0, 1) });
    await run('playlist.create', { name: 'B', trackIds: tracks.slice(1, 2) });
    const dir = mkdtempSync(join(tmpdir(), 'nusic-all-'));
    writeFileSync(join(dir, 'A.m3u8'), 'mine');
    saveTo = dir;
    await run('playlist.exportAll', { format: 'm3u8' });
    expect(readFileSync(join(dir, 'A.m3u8'), 'utf8')).toBe('mine');
    expect(readFileSync(join(dir, 'A 2.m3u8'), 'utf8')).toContain('#PLAYLIST:A');
    expect(readFileSync(join(dir, 'B.m3u8'), 'utf8')).toContain('#PLAYLIST:B');
    const count = (await service.list()).length; // the built-in smart playlists too
    expect(readdirSync(dir)).toHaveLength(count + 1);
    expect(notices.at(-1)).toMatchObject({ params: { count } });
  });
});
