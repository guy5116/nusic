// Removing songs (phase-4 §4.9 "Deletion wording everywhere", ADR-200–203) against real files and
// the real scanner run in this process: "Remove from library" leaves the file and keeps it out of
// scans until brought back; "Delete file…" moves it to a stand-in trash after a confirmation that
// offers "don't download again"; Undo puts both back (data-model.md §Undo).
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { EventPayload } from '../../shared/ipc/contract';
import type { ScanJob } from '../../shared/scanner-protocol';
import { EDIT_MAX } from '../../shared/tag-edit';
import { runJob } from '../../utility/scan-core';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { createRemoval, type Question } from './removal';
import { LibraryRepo } from './repo';
import { Roots } from './roots';
import { createLibrary } from './service';
import { registerUndo, UndoLog } from './undo';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');

/** The scanner utility run in this process, its messages cloned as the real channel would. */
function child() {
  const ee = new EventEmitter();
  return {
    postMessage: (job: ScanJob) => {
      void runJob(structuredClone(job), (m) => {
        const copy = structuredClone(m);
        setImmediate(() => ee.emit('message', copy));
      });
    },
    on: (event: string, listener: (arg: never) => void) =>
      ee.on(event, listener as (a: unknown) => void),
    kill: () => true,
  };
}

async function setup() {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-removal-')));
  const lib = join(dir, 'Library');
  const trash = join(dir, 'Trash');
  mkdirSync(join(lib, 'A'), { recursive: true });
  mkdirSync(trash);
  copyFileSync(join(audio, 'sine.flac'), join(lib, 'A/one.flac'));
  copyFileSync(join(audio, 'sine.opus'), join(lib, 'A/two.opus'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  const library = createLibrary({
    sqlite,
    pickFolder: () => Promise.resolve(null),
    managedDir: () => lib,
    spawnScanner: child,
    coversDir: join(dir, 'covers'),
    decodeCover: () => new Promise(() => undefined),
    onScan: () => undefined,
    onChanged: () => undefined,
  });
  const root = await new Roots(sqlite).add(lib, 'managed', 1);
  if (!root.ok) throw new Error('root');
  const rootId = root.value.id;
  const scan = (): Promise<unknown> => library.scanner.enqueue(rootId);
  await scan();

  const notices: EventPayload<'app.notice'>[] = [];
  const asked: Question[] = [];
  const answer = { yes: true, checked: false };
  const fail = { trash: false };
  const gone: number[] = [];
  const undoLog = new UndoLog(sqlite, Date.now);
  const removal = createRemoval({
    sqlite,
    repo: new LibraryRepo(sqlite),
    undoLog,
    ask: (q) => {
      asked.push(q);
      return Promise.resolve({ ...answer });
    },
    trash: (path) => {
      if (fail.trash) return Promise.reject(new Error('EPERM'));
      renameSync(path, join(trash, basename(path)));
      return Promise.resolve();
    },
    notify: (n) => notices.push(n),
    changed: (ids) => gone.push(...ids),
    rescan: (id) => void library.scanner.enqueue(id),
  });
  const none = (): undefined => undefined;
  registerUndo(undoLog, (n) => notices.push(n), {
    ...removal.undo,
    playlist_edit: none,
    playlist_delete: none,
    tag_edit: none,
    file_move: none,
    review: none,
    doctor_ignore: none,
    remux: none,
    history_import: none,
  });
  const id = (rel: string): number | undefined =>
    sqlite.prepare('SELECT id FROM tracks WHERE rel_path = ?').pluck().get(rel) as
      number | undefined;
  const playlist = (kind: 'manual' | 'linked', track: number): number => {
    const list = sqlite
      .prepare(`INSERT INTO playlists (name, kind) VALUES ('Mix', ?)`)
      .run(kind).lastInsertRowid;
    return Number(
      sqlite
        .prepare('INSERT INTO playlist_items (playlist_id, track_id, position) VALUES (?, ?, 1)')
        .run(list, track).lastInsertRowid,
    );
  };
  const item = (itemId: number): unknown =>
    sqlite.prepare('SELECT track_id, ghost_reason FROM playlist_items WHERE id = ?').get(itemId);
  const undo = async (): Promise<void> => {
    const entry = notices.findLast((n) => n.undo !== undefined)?.undo;
    await dispatch('edit.undo', { entry }, 'menu');
  };
  return {
    ...{ dir, lib, trash, sqlite, library, rootId, scan, removal },
    ...{ notices, asked, answer, fail, gone, id, playlist, item, undo },
  };
}

describe('Remove from library', () => {
  it('takes the song out, leaves its file, keeps it out of scans, and undo puts it back', async () => {
    const env = await setup();
    const { sqlite, removal, id, lib } = env;
    const one = id('A/one.flac') ?? 0;
    const listed = env.playlist('manual', one);
    sqlite
      .prepare(
        `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed,
        skipped) VALUES (?, '{}', 1, 1000, 1, 0)`,
      )
      .run(one);

    expect(await removal.remove([one], { ask: true })).toMatchObject({ ok: true });
    expect(env.asked).toEqual([]); // one song: the undo notice is enough
    expect(existsSync(join(lib, 'A/one.flac'))).toBe(true);
    expect(id('A/one.flac')).toBeUndefined();
    expect(env.item(listed)).toEqual({ track_id: null, ghost_reason: 'removed' });
    expect(env.gone).toEqual([one]);
    expect(env.notices.at(-1)).toMatchObject({
      messageKey: 'notice.library.removed',
      params: { count: 1 },
    });

    // A rescan, and the file changed since: it stays out.
    await env.scan();
    utimesSync(join(lib, 'A/one.flac'), new Date(), new Date(Date.now() + 60_000));
    await env.scan();
    expect(id('A/one.flac')).toBeUndefined();
    expect(env.library.roots().roots[0]).toMatchObject({ tracks: 1, removed: 1 });

    await env.undo();
    expect(id('A/one.flac')).toBe(one);
    expect(env.item(listed)).toEqual({ track_id: one, ghost_reason: null });
    expect(sqlite.prepare('SELECT track_id FROM plays').pluck().get()).toBe(one);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.removed');
    // Back for good: the next scan reads its change.
    await env.scan();
    expect(id('A/one.flac')).toBe(one);
    expect(env.library.roots().roots[0]).toMatchObject({ tracks: 2, removed: 0 });
  });

  it('keeps out a missing song (its drive unplugged), unless the Doctor removes it', async () => {
    const env = await setup();
    const away = join(env.dir, 'away');
    mkdirSync(away);
    const unplug = async (): Promise<void> => {
      renameSync(join(env.lib, 'A/one.flac'), join(away, 'one.flac'));
      await env.scan();
    };
    const plugIn = async (): Promise<void> => {
      renameSync(join(away, 'one.flac'), join(env.lib, 'A/one.flac'));
      await env.scan();
    };
    await unplug();
    await env.removal.remove([env.id('A/one.flac') ?? 0], { ask: true });
    await plugIn();
    expect(env.id('A/one.flac')).toBeUndefined();

    // The Doctor's "remove missing songs": the file is gone for good, so nothing is kept out.
    env.removal.addBack();
    await env.scan();
    await unplug();
    await env.removal.remove([env.id('A/one.flac') ?? 0], { ask: false, keepOut: false });
    expect(env.notices.at(-1)?.messageKey).toBe('notice.library.removedMissing');
    await plugIn();
    expect(env.id('A/one.flac')).toBeTypeOf('number');
  });

  it('asks before removing several, naming them; No changes nothing', async () => {
    const env = await setup();
    const ids = [env.id('A/one.flac') ?? 0, env.id('A/two.opus') ?? 0];
    env.answer.yes = false;
    expect(await env.removal.remove(ids, { ask: true })).toMatchObject({ ok: true });
    expect(env.asked[0]?.message).toBe('Remove 2 songs from the library?');
    expect(env.asked[0]?.detail).toContain('A/one.flac\nA/two.opus');
    expect(env.asked[0]?.checkbox).toBeUndefined();
    expect(env.id('A/one.flac')).toBe(ids[0]);
    expect(env.id('A/two.opus')).toBe(ids[1]);
  });

  it('brings removed songs back with the next scan when asked', async () => {
    const env = await setup();
    await env.removal.remove([env.id('A/one.flac') ?? 0], { ask: false });
    expect(env.removal.addBack(env.rootId)).toBe(1);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.library.addedBack');
    await env.scan();
    expect(env.id('A/one.flac')).toBeTypeOf('number');
    expect(env.removal.addBack()).toBe(0);
    // A folder taken out of the library keeps its own, for when it is added again.
    await env.removal.remove([env.id('A/one.flac') ?? 0], { ask: false });
    env.sqlite.prepare('UPDATE library_roots SET removed_at = 1').run();
    expect(env.removal.addBack()).toBe(0);
    expect(env.sqlite.prepare('SELECT count(*) FROM removed_files').pluck().get()).toBe(1);
  });

  it('lets a file filed on purpose at a removed path in (a download, a watch-folder import)', async () => {
    const env = await setup();
    await env.removal.remove([env.id('A/two.opus') ?? 0], { ask: false });
    rmSync(join(env.lib, 'A/two.opus'));
    copyFileSync(join(audio, 'sine.opus'), join(env.lib, 'A/two.opus'));
    expect(await env.library.index(env.rootId, 'A/two.opus')).toBeTypeOf('number');
    expect(env.sqlite.prepare('SELECT count(*) FROM removed_files').pluck().get()).toBe(0);
  });

  it('refuses more songs than one undo entry holds', async () => {
    const env = await setup();
    const many = Array.from({ length: EDIT_MAX + 1 }, (_, i) => i + 1);
    expect(await env.removal.remove(many, { ask: true })).toMatchObject({ ok: false });
    expect(
      await env.removal.trash(
        many.map((trackId) => ({ trackId, keep: null })),
        { offerExclude: true },
      ),
    ).toMatchObject({ ok: false });
    expect(env.notices.map((n) => n.messageKey)).toEqual([
      'notice.library.tooMany',
      'notice.library.tooMany',
    ]);
    expect(env.asked).toEqual([]);
  });
});

describe('Delete file', () => {
  it('trashes a downloaded song after asking, ticks "don\'t download again" for a linked playlist, and undoes', async () => {
    const env = await setup();
    const { sqlite, removal, id } = env;
    const two = id('A/two.opus') ?? 0;
    sqlite
      .prepare(
        `INSERT INTO track_sources (track_id, kind, source_id, url, downloaded_at)
        VALUES (?, 'youtube', 'abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk', 1)`,
      )
      .run(two);
    const linked = env.playlist('linked', two);
    env.answer.checked = true;

    await removal.trash([{ trackId: two, keep: null }], { offerExclude: true });
    expect(env.asked[0]).toMatchObject({
      message: 'Move 1 file to the trash?',
      yes: 'Move to trash',
      checkbox: { label: 'Don’t download this song again', checked: true },
    });
    expect(env.asked[0]?.detail).toContain('A/two.opus');
    expect(readdirSync(env.trash)).toEqual(['two.opus']);
    expect(id('A/two.opus')).toBeUndefined();
    expect(env.item(linked)).toEqual({ track_id: null, ghost_reason: 'excluded' });
    const excluded = (): unknown =>
      sqlite.prepare('SELECT kind, source_id, reason FROM excluded_sources').all();
    expect(excluded()).toEqual([{ kind: 'youtube', source_id: 'abcdefghijk', reason: 'deleted' }]);
    // A file that is gone needs no keeping out.
    expect(sqlite.prepare('SELECT count(*) FROM removed_files').pluck().get()).toBe(0);

    await env.undo();
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.trash');
    expect(id('A/two.opus')).toBe(two);
    // Its file is in the trash: the song is back as missing until the user restores it.
    expect(
      sqlite.prepare('SELECT missing_since FROM tracks WHERE id = ?').pluck().get(two),
    ).not.toBeNull();
    expect(env.item(linked)).toEqual({ track_id: two, ghost_reason: null });
    expect(excluded()).toEqual([]);
  });

  it('offers no box for a song that was never downloaded, and leaves a missing file alone', async () => {
    const env = await setup();
    const one = env.id('A/one.flac') ?? 0;
    const listed = env.playlist('manual', one);
    await env.removal.trash([{ trackId: one, keep: null }], { offerExclude: true });
    expect(env.asked[0]?.checkbox).toBeUndefined();
    expect(env.item(listed)).toEqual({ track_id: null, ghost_reason: 'removed' });

    // Gone from disk behind the app's back: nothing to trash, so nothing is asked.
    const two = env.id('A/two.opus') ?? 0;
    rmSync(join(env.lib, 'A/two.opus'));
    await env.scan();
    await env.removal.trash([{ trackId: two, keep: null }], { offerExclude: true });
    expect(env.asked).toHaveLength(1);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.library.nothingToDelete');
    expect(env.id('A/two.opus')).toBe(two);
  });

  it('leaves the box unticked outside a linked playlist, and an unticked box excludes nothing', async () => {
    const env = await setup();
    const two = env.id('A/two.opus') ?? 0;
    env.sqlite
      .prepare(
        `INSERT INTO track_sources (track_id, kind, source_id, url, downloaded_at)
        VALUES (?, 'youtube', 'abcdefghijk', 'https://www.youtube.com/watch?v=abcdefghijk', 1)`,
      )
      .run(two);
    const listed = env.playlist('manual', two);
    await env.removal.trash([{ trackId: two, keep: null }], { offerExclude: true });
    expect(env.asked[0]?.checkbox).toEqual({
      label: 'Don’t download this song again',
      checked: false,
    });
    expect(env.item(listed)).toEqual({ track_id: null, ghost_reason: 'removed' });
    expect(env.sqlite.prepare('SELECT count(*) FROM excluded_sources').pluck().get()).toBe(0);
  });

  it('keeps the song when its file cannot go to the trash, and says so', async () => {
    const env = await setup();
    const one = env.id('A/one.flac') ?? 0;
    env.fail.trash = true;
    await env.removal.trash([{ trackId: one, keep: null }], { offerExclude: true });
    expect(env.id('A/one.flac')).toBe(one);
    expect(existsSync(join(env.lib, 'A/one.flac'))).toBe(true);
    expect(env.notices.map((n) => n.messageKey)).toEqual(['notice.library.trashFailed']);
  });

  // Windows makes symbolic links only with Developer Mode or as an administrator.
  it.skipIf(process.platform === 'win32')(
    'never trashes a file outside the library folder, through a link put there after the scan',
    async () => {
      const env = await setup();
      const one = env.id('A/one.flac') ?? 0;
      const outside = join(env.dir, 'outside.flac');
      writeFileSync(outside, 'not music');
      rmSync(join(env.lib, 'A/one.flac'));
      symlinkSync(outside, join(env.lib, 'A/one.flac'));
      await env.removal.trash([{ trackId: one, keep: null }], { offerExclude: true });
      expect(existsSync(outside)).toBe(true);
      expect(readdirSync(env.trash)).toEqual([]);
      expect(env.id('A/one.flac')).toBe(one);
      expect(env.notices.at(-1)?.messageKey).toBe('notice.library.trashFailed');
    },
  );

  it('changes nothing when the confirmation is answered No', async () => {
    const env = await setup();
    env.answer.yes = false;
    await env.removal.trash([{ trackId: env.id('A/one.flac') ?? 0, keep: null }], {
      offerExclude: true,
    });
    expect(existsSync(join(env.lib, 'A/one.flac'))).toBe(true);
    expect(env.id('A/one.flac')).toBeTypeOf('number');
    expect(env.gone).toEqual([]);
  });
});
