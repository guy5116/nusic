// The tag editor in main (phase-4 §4.6): bulk edits as the preview showed them, the watched-root
// confirmation, renames, and undo, against real files, the real tagger and the real scanner.
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { inProcessTagger } from '../../../tests/fixtures/tagger';
import type { EventPayload } from '../../shared/ipc/contract';
import { DEFAULT_ALBUM_TEMPLATE, DEFAULT_SINGLES_TEMPLATE } from '../../shared/naming';
import { ok } from '../../shared/result';
import type { ScanJob } from '../../shared/scanner-protocol';
import type { SettingId, SettingValue } from '../../shared/settings';
import { changes, fixValues, renamed, type TagEdit } from '../../shared/tag-edit';
import { runJob } from '../../utility/scan-core';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import { Covers } from '../library/covers';
import { LibraryRepo } from '../library/repo';
import { Roots } from '../library/roots';
import { Scanner, type ScannerChild } from '../library/scan';
import { registerUndo, UndoLog } from '../library/undo';
import { createTagEditor, type EditorDeps } from './editor';
import { createTaglibTagWriter, type TaggerChild } from './taglib-tag-writer';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');
const md5 = (p: string): string => createHash('md5').update(readFileSync(p)).digest('hex');
const COVER = (() => {
  const data = readFileSync(join(audio, 'cover.jpg'));
  return { data, hash: createHash('sha256').update(data).digest('hex') };
})();

/** The scanner utility, run in this process. */
const scannerChild = (): ScannerChild => {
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
    kill: () => {
      setImmediate(() => ee.emit('exit', 0));
      return true;
    },
  };
};

async function setup(o: { answer?: boolean; autoTag?: boolean; tagger?: () => TaggerChild } = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-editor-')));
  const managed = join(dir, 'Managed');
  const watched = join(dir, 'Watched');
  mkdirSync(join(managed, 'In'), { recursive: true });
  mkdirSync(join(watched, 'Mine'), { recursive: true });
  copyFileSync(join(audio, 'sine.flac'), join(managed, 'In/one.flac'));
  copyFileSync(join(audio, 'sine.m4a'), join(managed, 'In/two.m4a'));
  copyFileSync(join(audio, 'sine-cbr.mp3'), join(watched, 'Mine/three.mp3'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  const roots = new Roots(sqlite);
  const m = await roots.add(managed, 'managed', 1);
  const w = await roots.add(watched, 'watched', 1);
  if (!m.ok || !w.ok) throw new Error('roots');
  const scanner = new Scanner({
    sqlite,
    repo: new LibraryRepo(sqlite),
    spawn: scannerChild,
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
  await scanner.enqueue(m.value.id);
  await scanner.enqueue(w.value.id);

  const notices: EventPayload<'app.notice'>[] = [];
  const asked: { message: string; detail: string }[] = [];
  const settings: Record<string, unknown> = {
    'tags.id3v2Version': 4,
    'tags.autoTag': o.autoTag ?? false,
    'network.offline': false,
  };
  const enrich = vi.fn<EditorDeps['enrich']>(() => Promise.resolve(null));
  const undoLog = new UndoLog(sqlite, Date.now);
  const undoDir = join(dir, 'userData', 'undo');
  const editor = createTagEditor({
    sqlite,
    writer: createTaglibTagWriter({
      spawn: o.tagger ?? inProcessTagger,
      roots: () => roots.active().map((r) => r.path),
      staging: join(dir, 'staging'),
    }),
    roots,
    undoLog,
    undoDir,
    settings: { get: <Id extends SettingId>(id: Id) => settings[id] as SettingValue<Id> },
    confirm: (q) => {
      asked.push(q);
      return Promise.resolve(o.answer ?? true);
    },
    notify: (n) => notices.push(n),
    rescan: (id) => scanner.enqueue(id),
    cover: (hash) =>
      Promise.resolve(hash === COVER.hash ? { data: COVER.data, mime: 'image/jpeg' } : null),
    enrich,
    acoustid: { status: () => Promise.resolve('no-key'), identify: () => Promise.resolve(null) },
  });
  registerUndo(undoLog, (n) => notices.push(n), {
    playlist_edit: () => undefined,
    playlist_delete: () => undefined,
    tag_edit: (e) => editor.undo(e.payload),
    file_move: (e) => editor.undo(e.payload),
    library_remove: () => undefined,
    trash: () => undefined,
    doctor_ignore: () => undefined,
    remux: () => undefined,
    history_import: () => undefined,
    review: () => undefined,
  });
  const id = (rel: string): number =>
    sqlite.prepare('SELECT id FROM tracks WHERE rel_path = ?').pluck().get(rel) as number;
  const scan = (): Promise<unknown> => scanner.enqueue(w.value.id);
  return {
    dir,
    managed,
    watched,
    sqlite,
    editor,
    notices,
    asked,
    enrich,
    undoDir,
    id,
    settings,
    scan,
  };
}

describe('the tag editor', () => {
  it('writes a bulk edit as previewed, reindexes it, and undoes it', async () => {
    const env = await setup();
    const ids = [env.id('In/one.flac'), env.id('In/two.m4a')];
    const before = env.editor.load(ids, false);
    expect(before.map((t) => [t.rel, t.mode, t.writable])).toEqual([
      ['In/one.flac', 'managed', true],
      ['In/two.m4a', 'managed', true],
    ]);
    // The preview: the bulk values over each track's own, then what differs.
    const edits: TagEdit[] = before.map((t) => ({
      trackId: t.id,
      set: changes(t.values, { ...t.values, album: 'Bulk Album', year: 1999, genres: ['Ambient'] }),
      rename: null,
    }));
    expect(edits[0]?.set).toMatchObject({ album: 'Bulk Album', year: 1999 });
    expect(await dispatch('tags.apply', { edits }, 'menu')).toEqual(ok({}));
    expect(env.asked).toEqual([]); // managed files: the preview was the confirmation
    const after = env.editor.load(ids, false);
    expect(after.map((t) => [t.values.album, t.values.year, t.values.genres])).toEqual([
      ['Bulk Album', 1999, ['Ambient']],
      ['Bulk Album', 1999, ['Ambient']],
    ]);
    // Fields it did not touch kept their values.
    expect(after.map((t) => t.values.title)).toEqual(before.map((t) => t.values.title));
    const saved = env.notices.find((n) => n.messageKey === 'notice.tags.saved');
    expect(saved?.undo).toBeTypeOf('number');
    expect(readdirSync(env.undoDir)).toHaveLength(1);

    await dispatch('edit.undo', { entry: saved?.undo }, 'menu');
    expect(env.editor.load(ids, false).map((t) => t.values)).toEqual(before.map((t) => t.values));
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.tags');
    expect(readdirSync(env.undoDir)).toEqual([]); // its snapshot went with its entry
  });

  it("embeds a stored cover for the Doctor's art fix and takes it out again on undo", async () => {
    const env = await setup();
    const id = env.id('In/one.flac');
    const cover = (): unknown =>
      env.sqlite.prepare('SELECT cover_hash FROM tracks WHERE id = ?').pluck().get(id);
    const before = cover();
    expect(before).not.toBe(COVER.hash);
    const edit = { trackId: id, set: {}, rename: null, cover: COVER.hash };
    expect(await dispatch('tags.apply', { edits: [edit] }, 'menu')).toEqual(ok({}));
    expect(cover()).toBe(COVER.hash);
    const saved = env.notices.find((n) => n.messageKey === 'notice.tags.saved');
    await dispatch('edit.undo', { entry: saved?.undo }, 'menu');
    expect(cover()).toBe(before);
    // A cover that isn't stored writes nothing.
    await dispatch('tags.apply', { edits: [{ ...edit, cover: '0'.repeat(64) }] }, 'menu');
    expect(cover()).toBe(before);
  });

  it('asks before changing a watched folder, naming the files, and writes nothing on No', async () => {
    const env = await setup({ answer: false });
    const file = join(env.watched, 'Mine/three.mp3');
    const hash = md5(file);
    const [t] = env.editor.load([env.id('Mine/three.mp3')], false);
    if (!t) throw new Error('not indexed');
    expect(t.mode).toBe('watched');
    const set = changes(t.values, fixValues({ ...t.values, title: 'shouting title' }, 'upper'));
    await dispatch('tags.apply', { edits: [{ trackId: t.id, set, rename: null }] }, 'menu');
    expect(env.asked).toHaveLength(1);
    expect(env.asked[0]?.detail).toContain('Mine/three.mp3');
    expect(md5(file)).toBe(hash);
    expect(env.notices).toEqual([]);

    const yes = await setup({ answer: true });
    const [u] = yes.editor.load([yes.id('Mine/three.mp3')], false);
    if (!u) throw new Error('not indexed');
    await dispatch('tags.apply', { edits: [{ trackId: u.id, set, rename: null }] }, 'menu');
    expect(yes.editor.load([u.id], false)[0]?.values.title).toBe('SHOUTING TITLE');
  });

  it('files a renamed track by the naming template and moves it back on undo', async () => {
    const env = await setup();
    const [t] = env.editor.load([env.id('In/one.flac')], false);
    if (!t) throw new Error('not indexed');
    const values = {
      ...t.values,
      artists: ['Ann'],
      albumArtists: ['Ann'],
      album: 'First',
      title: 'Song',
      track: 1,
    };
    const to = renamed(t.rel, values, {
      album: DEFAULT_ALBUM_TEMPLATE,
      singles: DEFAULT_SINGLES_TEMPLATE,
    });
    expect(to).toBe('Ann/First/01 - Song.flac');
    await dispatch(
      'tags.apply',
      { edits: [{ trackId: t.id, set: changes(t.values, values), rename: to }] },
      'menu',
    );
    expect(existsSync(join(env.managed, 'Ann/First/01 - Song.flac'))).toBe(true);
    expect(existsSync(join(env.managed, 'In/one.flac'))).toBe(false);
    expect(env.editor.load([t.id], false)[0]).toMatchObject({ rel: to, values: { title: 'Song' } });

    await dispatch('edit.undo', {}, 'menu');
    expect(env.editor.load([t.id], false)[0]).toMatchObject({
      rel: 'In/one.flac',
      values: t.values,
    });
    expect(existsSync(join(env.managed, 'Ann'))).toBe(false); // the folders it made went too
  });

  // Names filing would sanitize: undo must give the user's own names back, not refile them.
  it.skipIf(process.platform === 'win32')(
    'puts a renamed file back under exactly its old name and folder',
    async () => {
      const env = await setup();
      const old = 'Live: 1999/What?  .mp3';
      mkdirSync(join(env.watched, 'Live: 1999'));
      copyFileSync(join(audio, 'sine-cbr.mp3'), join(env.watched, old));
      await env.scan();
      const trackId = env.id(old);
      await env.editor.apply([{ trackId, set: {}, rename: 'Ann/Singles/What.mp3' }]);
      expect(existsSync(join(env.watched, 'Live: 1999'))).toBe(false);
      await dispatch('edit.undo', {}, 'menu');
      expect(existsSync(join(env.watched, old))).toBe(true);
      expect(existsSync(join(env.watched, 'Ann'))).toBe(false);
      expect(env.editor.load([trackId], false)[0]?.rel).toBe(old);
    },
  );

  it('keeps an undo it could not finish, and finishes it once the old name is free', async () => {
    const env = await setup();
    const trackId = env.id('In/one.flac');
    await env.editor.apply([{ trackId, set: {}, rename: 'Ann/Singles/Song.flac' }]);
    // Something else took the old name since: it is never replaced.
    copyFileSync(join(audio, 'sine.flac'), join(env.managed, 'In/one.flac'));
    const blocker = md5(join(env.managed, 'In/one.flac'));
    await dispatch('edit.undo', {}, 'menu');
    expect(md5(join(env.managed, 'In/one.flac'))).toBe(blocker);
    expect(existsSync(join(env.managed, 'Ann/Singles/Song.flac'))).toBe(true);
    const missed = env.notices.at(-1);
    expect(missed).toMatchObject({ messageKey: 'notice.undo.tagsSome', params: { count: 1 } });
    expect(missed?.undo).toBeTypeOf('number');

    rmSync(join(env.managed, 'In/one.flac'));
    await dispatch('edit.undo', { entry: missed?.undo }, 'menu');
    expect(env.editor.load([trackId], false)[0]?.rel).toBe('In/one.flac');
    // The blocker's row, indexed meanwhile, stays as a missing track: its file is gone.
    const ghost = env.sqlite
      .prepare(
        "SELECT rel_path AS rel, missing_since AS m FROM tracks WHERE rel_path LIKE '%#gone-%'",
      )
      .get() as { rel: string; m: number | null } | undefined;
    expect(ghost?.rel).toMatch(/^In\/one\.flac#gone-\d+$/);
    expect(ghost?.m).toBeTypeOf('number');
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.tags');
    expect(readdirSync(env.undoDir)).toEqual([]);
  });

  it('keeps the undo of a file the tagger replaced just before it died (ADR-466)', async () => {
    // The tagger renames the new file over the old, then dies before its answer reaches main.
    const dies = (): TaggerChild => {
      const real = inProcessTagger();
      const ee = new EventEmitter();
      real.on('message', (m) => {
        if ((m as { ok?: unknown }).ok === true) ee.emit('exit', 9);
        else ee.emit('message', m);
      });
      return {
        postMessage: (m) => {
          real.postMessage(m);
        },
        on: (event: string, listener: (arg: never) => void) =>
          ee.on(event, listener as (a: unknown) => void),
        kill: () => real.kill(),
      };
    };
    let spawned = 0; // the next tagger, started for the undo, lives
    const env = await setup({ tagger: () => (spawned++ === 0 ? dies() : inProcessTagger()) });
    const id = env.id('In/one.flac');
    const file = join(env.managed, 'In/one.flac');
    const bytes = md5(file);
    const [t] = env.editor.load([id], false);
    if (!t) throw new Error('not indexed');
    const set = changes(t.values, { ...t.values, album: 'Changed' });
    await env.editor.apply([{ trackId: id, set, rename: null }]);
    expect(md5(file)).not.toBe(bytes); // the file changed, though main heard of no success
    expect(env.notices.map((n) => n.messageKey)).toEqual(['notice.tags.failed']);
    // It may have changed, so the library read it again: it shows the new album.
    expect(env.editor.load([id], false)[0]?.values.album).toBe('Changed');
    // Its undo line was saved first, so undo still puts the old tags back.
    await dispatch('edit.undo', {}, 'menu');
    expect(env.editor.load([id], false)[0]?.values).toEqual(t.values);
    expect(env.notices.at(-1)?.messageKey).toBe('notice.undo.tags');
  });

  it('refuses renames the editor could not have made', async () => {
    const env = await setup();
    const trackId = env.id('In/one.flac');
    for (const rename of ['../out.flac', 'In/one.mp3', 'a/con:.flac'])
      expect((await env.editor.apply([{ trackId, set: {}, rename }])).ok).toBe(false);
    expect(existsSync(join(env.managed, 'In/one.flac'))).toBe(true);
  });

  it('widens to whole albums, and proposes auto-tag values without writing them', async () => {
    const env = await setup();
    const one = env.id('In/one.flac');
    await env.editor.apply([
      {
        trackId: one,
        set: { album: 'Shared', albumArtists: ['Ann'], artists: ['Ann'] },
        rename: null,
      },
      {
        trackId: env.id('In/two.m4a'),
        set: { album: 'Shared', albumArtists: ['Ann'] },
        rename: null,
      },
    ]);
    expect(
      env.editor
        .load([one], true)
        .map((t) => t.rel)
        .sort(),
    ).toEqual(['In/one.flac', 'In/two.m4a']);
    const [t0] = env.editor.load([one], false);
    if (!t0) throw new Error('not indexed');

    expect(await env.editor.lookup([{ id: one, values: t0.values }])).toMatchObject({
      ok: false,
      error: { code: 'AUTOTAG_OFF' },
    });
    env.settings['tags.autoTag'] = true;
    const [t] = env.editor.load([one], false);
    if (!t) throw new Error('not indexed');
    env.enrich.mockResolvedValueOnce({
      info: { ...t.values, artists: ['Ann'], album: 'Real', title: 'Real Title' },
      releaseId: 'r',
    });
    const hash = md5(join(env.managed, 'In/one.flac'));
    // The editor's values are looked up (say, an artist filled in from the file name).
    const r = await env.editor.lookup([
      { id: one, values: { ...t.values, artists: ['From Name'] } },
    ]);
    expect(env.enrich.mock.calls[0]?.[0].artists).toEqual(['From Name']);
    expect(r).toEqual(
      ok([
        {
          trackId: one,
          set: expect.objectContaining({ album: 'Real', title: 'Real Title' }) as unknown,
        },
      ]),
    );
    expect(md5(join(env.managed, 'In/one.flac'))).toBe(hash);
  });
});
