// Linked playlists, followed uploads and provenance (phase-3 §3.6) on a real SQLite database:
// the diff and resync of a Spotify list (answers in the fake Web API's shapes) and of a YouTube
// Music list (the fake yt-dlp's recorded scenario), undo of a sync, a followed channel's uploads
// with its length filter, the schedule, and that an excluded source is never downloaded again.
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { songRecord } from '../../../tests/fixtures/imports';
import { songs, type Song } from '../../../tests/fixtures/playlists';
import { trackObject } from '../../../tests/fixtures/spotify';
import type { EventPayload } from '../../shared/ipc/contract';
import type { ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import type { Listed } from '../downloads/service';
import { ResolveSchema } from '../downloads/ytdlp';
import { readsHere } from '../db/reader';
import { createPlaylists } from '../library/playlist-service';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { UndoLog } from '../library/undo';
import { toItem } from '../spotify/api';
import { createLinked, plan, type LinkedDeps } from './linked';
import { createImports } from './sessions';

const HOUR = 3_600_000;
const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

const command = async (id: string, args: unknown = {}): Promise<void> => {
  const r = await dispatch(id, args, 'menu');
  if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
};

/** A Spotify playlist entry as the fake Web API answers it, read as `spotify/api.ts` does. */
const fromSpotify = (s: Song, i: number): ImportItem => {
  const item = toItem(trackObject(s, i));
  if (!item) throw new Error('not a song');
  return item;
};

/** The recorded YouTube Music playlist (fake yt-dlp scenario `linked`), version 1 or 2. */
function recorded(version: 1 | 2): Listed {
  const file = join(
    import.meta.dirname,
    '../../../tests/fixtures/fake-tools/scenarios/linked.resolve',
  );
  const lines = readFileSync(file, 'utf8')
    .split(/\r?\n/u)
    .filter((l) => l.startsWith(version === 1 ? 'once out ' : 'later out '));
  const r = ResolveSchema.parse(JSON.parse(lines[0]?.replace(/^\S+ out /u, '') ?? '{}'));
  return {
    title: r.title ?? r.id,
    uploader: r.uploader ?? null,
    entries: (r.entries ?? []).map((e) => ({
      kind: 'youtube',
      id: e.id,
      url: e.url ?? '',
      title: e.title ?? e.id,
      artist: e.channel ?? null,
      durationS: e.duration ?? null,
    })),
  };
}

interface Setup {
  db: Database.Database;
  library: Song[];
  repo: PlaylistRepo;
  notices: EventPayload<'app.notice'>[];
  queued: string[][];
  opened: string[];
  clock: { now: number; offline: boolean };
  /** What the readers answer next. */
  upstream: { list: ImportItem[]; entries: Listed };
  reads: string[];
  linked: ReturnType<typeof createLinked>;
  imports: ReturnType<typeof createImports>;
  playlists: ReturnType<typeof createPlaylists>;
}

function setup(more: Partial<LinkedDeps> = {}): Setup {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-linked-')));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(join(dir, 'M'));
  const library = songs(8, 7);
  new LibraryRepo(db).applyBatch(1, library.map(songRecord), 1);
  const notices: EventPayload<'app.notice'>[] = [];
  const queued: string[][] = [];
  const views: string[] = [];
  const clock = { now: 1_000 * HOUR, offline: false };
  const upstream: Setup['upstream'] = { list: [], entries: recorded(1) };
  const reads: string[] = [];
  const playlists = createPlaylists({
    sqlite: db,
    reads: readsHere(db),
    upNext: () => [],
    confirm: () => Promise.resolve(true),
    saveFile: () => Promise.resolve(null),
    pickFolder: () => Promise.resolve(null),
    notify: (x) => notices.push(x),
    onChanged: () => undefined,
    open: () => undefined,
  });
  const imports = createImports({
    sqlite: db,
    parse: () => Promise.reject(new Error('no files here')),
    pickFile: () => Promise.resolve(null),
    createPlaylist: (name) => playlists.create(name),
    notify: (x) => notices.push(x),
    publishDraft: () => undefined,
    changed: () => undefined,
    playlistsChanged: () => undefined,
    open: () => undefined,
  });
  const linked = createLinked({
    sqlite: db,
    readList: (ref) => {
      reads.push(ref);
      return Promise.resolve(ok(upstream.list));
    },
    listEntries: (url, items) => {
      reads.push(`${url} ${String(items ?? '')}`.trim());
      return Promise.resolve(ok(upstream.entries));
    },
    queue: (urls) => {
      queued.push(urls);
      return Promise.resolve(ok(undefined));
    },
    match: () => void imports.resume(),
    createPlaylist: (name, origin) => playlists.create(name, origin),
    current: () => null,
    openExternal: (url) => views.push(url) > 0,
    isOffline: () => clock.offline,
    notify: (x) => notices.push(x),
    changed: () => undefined,
    open: (v) => views.push(v),
    now: () => clock.now,
    random: () => 0.5,
    ...more,
  });
  return {
    db,
    library,
    repo: new PlaylistRepo(db),
    notices,
    queued,
    opened: views,
    clock,
    upstream,
    reads,
    linked,
    imports,
    playlists,
  };
}

/** The playlist as its page shows it: a track's title, a ghost's in brackets (with its reason). */
function shown(s: Setup, id: number): string[] {
  const p = s.repo.get(id);
  const title = s.db.prepare('SELECT title FROM tracks WHERE id = ?').pluck();
  const reason = s.db.prepare('SELECT ghost_reason FROM playlist_items WHERE id = ?').pluck();
  return (p?.trackIds ?? []).map((t, i) =>
    t === null
      ? `[${p?.ghosts[i]?.title ?? '?'}${reason.get(p?.itemIds[i]) === 'excluded' ? ' ✗' : ''}]`
      : (title.get(t) as string),
  );
}

/** A Spotify playlist imported through a draft, as `spotify.read` makes one (ADR-183). */
async function importSpotify(s: Setup, list: ImportItem[]): Promise<number> {
  s.imports.fromLists('spotify-api', 'Ada Listener', [
    {
      name: 'Kitchen Radio',
      liked: false,
      items: list,
      skipped: 0,
      ref: 'spotify:playlist:1nUsicKitchenRadio000c3',
    },
  ]);
  const token = s.imports.draft()?.token ?? '';
  await command('import.start', { token });
  await s.imports.resume();
  const [row] = s.imports.list();
  if (row?.status !== 'done' || row.playlistId === null) throw new Error('not imported');
  return row.playlistId;
}

const link = (s: Setup, id: number): Record<string, unknown> =>
  JSON.parse(
    s.db.prepare('SELECT link_json FROM playlists WHERE id = ?').pluck().get(id) as string,
  ) as Record<string, unknown>;

describe('plan: a re-check against the last list', () => {
  const rows = (...keys: (string | null)[]) => keys.map((key, i) => ({ id: i + 1, key }));

  it('counts songs added, removed and moved', () => {
    const p = plan(rows('a', 'b', 'c'), ['a', 'b', 'c'], ['c', 'a', 'd']);
    expect(p).toMatchObject({ added: 1, removed: 1, moved: 1, drop: [2] });
    expect(p.slots).toEqual([3, 1, null]);
    expect([...p.positions]).toEqual([
      [3, 1],
      [1, 2],
    ]);
    expect(plan(rows('a', 'b'), ['a', 'b'], ['a', 'b'])).toMatchObject({
      added: 0,
      removed: 0,
      moved: 0,
    });
  });

  it('keeps a row added by hand after the row it followed, and drops no more than upstream did', () => {
    // b was listed twice and once by hand (a third row); upstream dropped one b.
    const p = plan(rows('a', 'b', null, 'b', 'b'), ['a', 'b', 'b'], ['b', 'a']);
    expect(p.drop).toEqual([4]);
    expect(p.removed).toBe(1);
    // The hand-added row followed b (now first): it stays right after it.
    expect(p.positions.get(2)).toBe(1);
    expect(p.positions.get(1)).toBe(2);
    // The b row past what upstream lists stays, as the user's own, still after the one it followed.
    expect(p.positions.get(3)).toBeCloseTo(4 / 3);
    expect(p.positions.get(5)).toBeCloseTo(5 / 3);
  });
});

describe('a linked Spotify playlist', () => {
  it('follows upstream: added, removed and moved songs, in one undoable edit; no file is touched', async () => {
    const s = setup();
    const [a, b, c, d] = s.library as [Song, Song, Song, Song];
    const [x, y] = songs(2, 99).map((z) => ({ ...z, artist: 'Nobody Known' })) as [Song, Song];
    const id = await importSpotify(s, [a, b, x, c].map(fromSpotify));
    expect(shown(s, id)).toEqual([a.title, b.title, `[${x.title}]`, c.title]);
    const files = s.db.prepare('SELECT count(*) FROM tracks').pluck().get();

    // Linking reads it once at once: unchanged since the import.
    s.upstream.list = [a, b, x, c].map(fromSpotify);
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(s.reads).toEqual(['spotify:playlist:1nUsicKitchenRadio000c3']);
    });
    await waitFor(() => {
      expect(s.linked.info(id)?.checkedAt).toBe(s.clock.now);
    });
    expect(s.repo.get(id)?.kind).toBe('linked');
    expect(s.notices.filter((n) => n.messageKey === 'notice.linked.synced')).toEqual([]);

    // Upstream: b and a swapped, x and c removed, d (owned) and y (not) added.
    s.upstream.list = [b, a, d, y].map(fromSpotify);
    const r = await s.linked.check(id);
    expect(r).toEqual(ok({ added: 2, removed: 2, moved: 1, at: s.clock.now }));
    await s.imports.resume();
    expect(shown(s, id)).toEqual([b.title, a.title, d.title, `[${y.title}]`]);
    expect(s.db.prepare('SELECT count(*) FROM tracks').pluck().get()).toBe(files);
    expect(s.imports.list()[0]).toMatchObject({ status: 'done', owned: 3, missing: 1 });
    const told = s.notices.find((n) => n.messageKey === 'notice.linked.synced');
    expect(told?.params).toMatchObject({ name: 'Kitchen Radio', added: 2, removed: 2, moved: 1 });
    expect(told?.undo).toBeTypeOf('number');

    // Undo puts the playlist back as it was before the sync.
    const entry = new UndoLog(s.db, () => s.clock.now).pop(told?.undo);
    if (typeof entry !== 'object' || entry?.kind !== 'playlist_edit') throw new Error('no undo');
    s.playlists.undo(entry);
    expect(shown(s, id)).toEqual([a.title, b.title, `[${x.title}]`, c.title]);

    // Nothing new upstream: nothing changes, and a manual check says so.
    s.upstream.list = [b, a, d, y].map(fromSpotify);
    await command('playlist.checkLink', { id });
    expect(s.notices.at(-1)?.messageKey).toBe('notice.linked.unchanged');
  });

  it('downloads what was added once matched, but never a source the user excluded', async () => {
    const s = setup({ tickMs: 20 });
    const [a] = s.library as [Song];
    const [x, y] = songs(2, 99).map((z) => ({ ...z, artist: 'Nobody Known' })) as [Song, Song];
    const id = await importSpotify(s, [a].map(fromSpotify));
    s.upstream.list = [a].map(fromSpotify);
    await command('playlist.link', { id });
    await command('playlist.linkOptions', { id, auto: true });
    s.upstream.list = [a, x, y].map(fromSpotify);
    await s.linked.check(id);
    await s.imports.resume();
    // The matcher picked a video for each (3.2); the user once deleted y's with "don't download
    // again" (ADR-202).
    const items = s.db
      .prepare(`SELECT id FROM import_items WHERE status = 'not_found' ORDER BY position`)
      .pluck()
      .all() as number[];
    items.forEach((item, i) => {
      const c = s.db
        .prepare(
          `INSERT INTO match_candidates (import_item_id, url, title, result_type, score, explain_json)
           VALUES (?, ?, 'x', 'video', 0.95, '{}')`,
        )
        .run(item, `https://www.youtube.com/watch?v=nusicLnkA0${String(i)}`).lastInsertRowid;
      s.db
        .prepare(`UPDATE import_items SET status = 'auto', chosen_candidate_id = ? WHERE id = ?`)
        .run(c, item);
    });
    s.db
      .prepare(`INSERT INTO excluded_sources (kind, source_id, reason, at) VALUES (?, ?, ?, ?)`)
      .run('youtube', 'nusicLnkA01', 'deleted', 1);
    // The schedule's next tick downloads them.
    s.linked.start();
    await waitFor(() => {
      expect(s.queued).toEqual([['https://www.youtube.com/watch?v=nusicLnkA00']]);
    });
    s.linked.stop();
    expect(shown(s, id)).toEqual([a.title, `[${x.title}]`, `[${y.title} ✗]`]);
    expect(link(s, id).pending).toEqual([]);
  });

  it('says why it can’t check, and tries again in an hour', async () => {
    const s = setup({
      readList: () =>
        Promise.resolve({
          ok: false,
          error: { code: 'SPOTIFY_NOT_CONNECTED', messageKey: 'error.spotify.notConnected' },
        } as Result<never>),
    });
    const id = await importSpotify(s, [fromSpotify(s.library[0] as Song, 0)]);
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(s.linked.info(id)?.error).toBe('error.spotify.notConnected');
    });
    expect(s.linked.info(id)?.nextAt).toBe(s.clock.now + HOUR);
    // Failing again, it waits its own interval: no hourly retries forever.
    await s.linked.check(id);
    expect(s.linked.info(id)?.nextAt).toBe(s.clock.now + 24 * HOUR);
    // Offline: nothing is read, and Check now says why.
    s.clock.offline = true;
    expect((await dispatch('playlist.checkLink', { id }, 'menu')).ok).toBe(false);
    expect(s.notices.at(-1)?.messageKey).toBe('error.net.offline');
  });

  it('a check that breaks is due again in an hour, not at the next tick', async () => {
    const s = setup({ readList: () => Promise.reject(new Error('broken')) });
    const id = await importSpotify(s, [fromSpotify(s.library[0] as Song, 0)]);
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(s.linked.info(id)?.error).toBe('error.internal');
    });
    expect(s.linked.info(id)?.nextAt).toBe(s.clock.now + HOUR);
  });
});

describe('a linked YouTube Music playlist', () => {
  /** A playlist the import sheet made from the recorded list, with the songs it downloaded. */
  function imported(s: Setup, downloaded: string[]): number {
    const id = s.playlists.create(
      'Late Night Drive',
      'https://music.youtube.com/playlist?list=PLnusic-linked',
    );
    const ids = s.db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
    downloaded.forEach((video, i) => {
      s.db
        .prepare(
          `INSERT INTO track_sources (track_id, kind, source_id, url, tool_version, downloaded_at)
           VALUES (?, 'youtube', ?, ?, '2026.12.12', 5)`,
        )
        .run(ids[i], video, `https://www.youtube.com/watch?v=${video}`);
    });
    s.playlists.append(id, ids.slice(0, downloaded.length));
    return id;
  }

  it('takes its first look, then follows the list; an excluded source stays an excluded ghost', async () => {
    const s = setup();
    const [a, b] = s.library as [Song, Song];
    const v1 = recorded(1);
    const id = imported(s, [v1.entries[0]?.id ?? '', v1.entries[1]?.id ?? '']);
    expect(s.linked.info(id)).toMatchObject({ site: 'youtube-music', on: false, follow: false });
    s.upstream.entries = v1;
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(link(s, id).keys).toEqual(v1.entries.map((e) => `youtube:${e.id}`));
    });
    // The first look changes nothing: songs left out at import stay out.
    expect(shown(s, id)).toEqual([a.title, b.title]);
    await command('playlist.linkOptions', { id, auto: true });

    // Version 2: the second song moved first, the third is gone, two were added; the user deleted
    // one of them before with "don't download again".
    const v2 = recorded(2);
    s.upstream.entries = v2;
    s.db
      .prepare(`INSERT INTO excluded_sources (kind, source_id, reason, at) VALUES (?, ?, ?, ?)`)
      .run('youtube', 'nusicLnk004', 'deleted', 1);
    s.clock.now += 25 * HOUR;
    const r = await s.linked.check(id);
    expect(r).toEqual(ok({ added: 2, removed: 1, moved: 1, at: s.clock.now }));
    expect(shown(s, id)).toEqual([b.title, '[Fourth Light ✗]', a.title, '[Fifth Avenue]']);
    expect(s.queued).toEqual([['https://www.youtube.com/watch?v=nusicLnk005']]);
    expect(s.linked.info(id)).toMatchObject({
      on: true,
      checkedAt: s.clock.now,
      nextAt: s.clock.now + 24 * HOUR,
      last: { added: 2, removed: 1, moved: 1 },
      error: null,
    });

    // A song the user deletes keeps its source in the ghost, so upstream removing it drops the row.
    new LibraryRepo(s.db).removeTracks([s.repo.get(id)?.trackIds[0] ?? 0], { exclude: true });
    s.upstream.entries = { ...v2, entries: v2.entries.slice(1) };
    await s.linked.check(id);
    expect(shown(s, id)).toEqual(['[Fourth Light ✗]', a.title, '[Fifth Avenue]']);
    expect(s.queued).toHaveLength(1);

    // Unlinked, it is a plain playlist again, and can be linked once more.
    await command('playlist.unlink', { id });
    expect(s.repo.get(id)?.kind).toBe('manual');
    expect(s.linked.info(id)).toMatchObject({ on: false, site: 'youtube-music' });
  });

  it('adds only what is new upstream: a song left out at import stays out', async () => {
    const s = setup();
    const [a] = s.library as [Song];
    const v1 = recorded(1);
    const id = imported(s, [v1.entries[0]?.id ?? '']); // Second Wind and Third Rail left out
    s.upstream.entries = v1;
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(link(s, id).keys).toHaveLength(3);
    });
    const fifth = recorded(2).entries.filter((e) => e.id === 'nusicLnk005');
    s.upstream.entries = { ...v1, entries: [...v1.entries, ...fifth] };
    expect(await s.linked.check(id)).toEqual(
      ok({ added: 1, removed: 0, moved: 0, at: s.clock.now }),
    );
    expect(shown(s, id)).toEqual([a.title, '[Fifth Avenue]']);
  });

  it('keeps what a refused download left, and queues it after the next check', async () => {
    const queued: string[][] = [];
    let refuse = true;
    const s = setup({
      queue: (urls) => {
        if (refuse) return Promise.resolve(err('NOTICE_PENDING', 'error.linked.notice'));
        queued.push(urls);
        return Promise.resolve(ok(undefined));
      },
    });
    const v1 = recorded(1);
    const id = imported(s, [v1.entries[0]?.id ?? '']);
    s.upstream.entries = v1;
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(link(s, id).keys).toHaveLength(3);
    });
    await command('playlist.linkOptions', { id, auto: true });
    const fifth = recorded(2).entries.filter((e) => e.id === 'nusicLnk005');
    s.upstream.entries = { ...v1, entries: [...v1.entries, ...fifth] };
    await s.linked.check(id);
    expect(s.linked.info(id)?.error).toBe('error.linked.notice');
    expect(link(s, id).urls).toEqual(['https://www.youtube.com/watch?v=nusicLnk005']);
    refuse = false;
    await s.linked.check(id);
    expect(queued).toEqual([['https://www.youtube.com/watch?v=nusicLnk005']]);
    expect(link(s, id)).toMatchObject({ urls: [], error: null });
  });

  it('runs due checks on its jittered schedule, one at a time, and none while offline', async () => {
    const s = setup({ tickMs: 20 });
    const v1 = recorded(1);
    const id = imported(s, [v1.entries[0]?.id ?? '']);
    s.upstream.entries = v1;
    await command('playlist.link', { id });
    await waitFor(() => {
      expect(s.reads).toHaveLength(1);
    });
    // Daily, give or take a tenth; at least six hours.
    await command('playlist.linkOptions', { id, hours: 6 });
    expect(s.linked.info(id)?.nextAt).toBe(s.clock.now + 6 * HOUR);
    expect((await dispatch('playlist.linkOptions', { id, hours: 5 }, 'menu')).ok).toBe(false);
    s.linked.start();
    s.clock.now += 5 * HOUR;
    await new Promise((r) => setTimeout(r, 100));
    expect(s.reads).toHaveLength(1);
    s.clock.offline = true;
    s.clock.now += 2 * HOUR;
    await new Promise((r) => setTimeout(r, 100));
    expect(s.reads).toHaveLength(1);
    s.clock.offline = false;
    await waitFor(() => {
      expect(s.reads).toHaveLength(2);
    });
    s.linked.stop();
  });
});

describe('following a channel’s uploads', () => {
  it('starts from what is there, then adds new uploads that pass the length filter', async () => {
    const s = setup();
    const upload = (id: string, durationS: number | null) => ({
      kind: 'youtube',
      id,
      url: `https://www.youtube.com/watch?v=${id}`,
      title: `Upload ${id}`,
      artist: 'Night Owl',
      durationS,
    });
    s.upstream.entries = {
      title: 'Night Owl - Videos',
      uploader: 'Night Owl',
      entries: [upload('nusicUpl003', 200), upload('nusicUpl002', 180)],
    };
    // Only a channel or an artist can be followed.
    expect(
      (await dispatch('import.follow', { url: 'https://www.youtube.com/watch?v=x' }, 'menu')).ok,
    ).toBe(false);
    await command('import.follow', { url: 'https://www.youtube.com/@nightowl' });
    expect(s.reads).toEqual(['https://www.youtube.com/@nightowl/videos 50']);
    const id = Number(s.opened.at(-1)?.split('/')[1]);
    expect(s.repo.get(id)).toMatchObject({ name: 'Night Owl', kind: 'linked', count: 0 });
    expect(s.linked.info(id)).toMatchObject({ follow: true, on: true, minS: 60, maxS: 900 });

    // A short teaser, a long mix and a new song: only the song joins.
    s.upstream.entries = {
      ...s.upstream.entries,
      entries: [
        upload('nusicUpl006', 30),
        upload('nusicUpl005', 3600),
        upload('nusicUpl004', 240),
        ...s.upstream.entries.entries,
      ],
    };
    expect(await s.linked.check(id)).toEqual(
      ok({ added: 1, removed: 0, moved: 0, at: s.clock.now }),
    );
    expect(shown(s, id)).toEqual(['[Upload nusicUpl004]']);
    // Seen ones never come back, filtered or not; a removed upload leaves its song alone.
    s.upstream.entries = { ...s.upstream.entries, entries: [upload('nusicUpl006', 30)] };
    expect(await s.linked.check(id)).toEqual(
      ok({ added: 0, removed: 0, moved: 0, at: s.clock.now }),
    );
    expect(shown(s, id)).toEqual(['[Upload nusicUpl004]']);
    expect(s.queued).toEqual([]); // auto-download is off until the user turns it on
    // Following it again opens the same playlist; lengths that leave nothing are refused.
    await command('import.follow', { url: 'https://www.youtube.com/@nightowl/videos' });
    expect(s.opened.at(-1)).toBe(`playlist/${String(id)}`);
    expect(s.reads).toHaveLength(3);
    expect((await dispatch('playlist.linkOptions', { id, minS: 1000 }, 'menu')).ok).toBe(false);
  });
});

describe('provenance', () => {
  it('names the source, the import and its score, the tool and the date; Open source opens it', async () => {
    const s = setup();
    const id = await importSpotify(s, [fromSpotify(s.library[0] as Song, 0)]);
    const track = s.repo.get(id)?.trackIds[0] ?? 0;
    const item = s.db.prepare('SELECT id FROM import_items').pluck().get();
    s.db
      .prepare(
        `INSERT INTO track_sources (track_id, kind, source_id, url, import_item_id, match_score,
           tool_version, downloaded_at) VALUES (?, 'youtube', 'nusicProv01', ?, ?, 0.93, '2026.12.12', 77)`,
      )
      .run(track, 'https://www.youtube.com/watch?v=nusicProv01', item);
    expect(s.linked.provenance(track)).toEqual([
      {
        site: 'youtube',
        url: 'https://www.youtube.com/watch?v=nusicProv01',
        importName: 'Kitchen Radio',
        sessionId: expect.any(String) as string,
        score: 0.93,
        toolVersion: '2026.12.12',
        downloadedAt: 77,
      },
    ]);
    await command('track.openSource', { trackId: track });
    expect(s.opened.at(-1)).toBe('https://www.youtube.com/watch?v=nusicProv01');
    expect((await dispatch('track.openSource', { trackId: track + 1 }, 'menu')).ok).toBe(false);
    expect(s.notices.at(-1)?.messageKey).toBe('error.linked.noSource');
  });
});
