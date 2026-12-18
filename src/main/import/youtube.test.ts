// An import's songs looked for on YouTube, end to end (phase-3 §3.2's `[auto]` criterion): the
// 200-track CSV of playlists.ts imports through the real sessions, the downloads service's
// search with its rate budget and match_cache, and the fake yt-dlp answering from synthetic
// candidates (tests/fixtures/candidates.ts, ADR-165). Each song lands in the class planned for
// it, the playlist keeps the file's order with ghosts for what isn't owned, a quit mid-search
// resumes without asking YouTube anything twice, and a matched song downloads into its ghost row.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { plan } from '../../../tests/fixtures/candidates';
import { ffmpegDir, setupDownloads, waitFor } from '../../../tests/fixtures/downloads';
import { inProcessParser, songRecord } from '../../../tests/fixtures/imports';
import { csv, songs, type Song } from '../../../tests/fixtures/playlists';
import { watchUrl } from '../../shared/find';
import type { EventPayload } from '../../shared/ipc/contract';
import type { Draft } from '../../shared/playlist-import';
import { dispatch } from '../commands/dispatcher';
import { readsHere } from '../db/reader';
import { createPlaylists } from '../library/playlist-service';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { createParser } from './parser';
import { createImports, type ImportsDeps } from './sessions';

const command = async (id: string, args: unknown = {}): Promise<void> => {
  const r = await dispatch(id, args, 'menu');
  if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
};

function setup(list: Song[], o: { deno?: boolean } = {}) {
  const { planned, searches } = plan(list);
  let hook: (sourceId: string, trackId: number) => void = () => undefined;
  const d = setupDownloads({
    hourly: 6000, // ~400 searches in one go: the budget's burst is an hour's twelfth
    ...(o.deno ? { deno: true } : {}),
    downloaded: (id, t) => {
      hook(id, t);
    },
  });
  const home = join(d.userData, 'toolhome');
  mkdirSync(home, { recursive: true });
  writeFileSync(join(home, 'searches.json'), JSON.stringify(searches));
  const owned = planned.filter((p) => p.verdict === 'owned');
  new LibraryRepo(d.sqlite).applyBatch(
    1,
    owned.map((p, i) => songRecord(p.song, i)),
    1,
  );
  const file = join(d.dir, 'Road Trip.csv');
  writeFileSync(file, csv(list));
  const notices: EventPayload<'app.notice'>[] = [];
  const drafts: (Draft | null)[] = [];
  const playlists = createPlaylists({
    sqlite: d.sqlite,
    reads: readsHere(d.sqlite),
    upNext: () => [],
    confirm: () => Promise.resolve(true),
    saveFile: () => Promise.resolve(null),
    pickFolder: () => Promise.resolve(null),
    notify: (x) => notices.push(x),
    onChanged: () => undefined,
    open: () => undefined,
  });
  /** One app launch's import service; a second call is the next launch. */
  const launch = (more: Partial<ImportsDeps> = {}) => {
    const imports = createImports({
      sqlite: d.sqlite,
      parse: createParser(inProcessParser, 20_000),
      pickFile: () => Promise.resolve(file),
      createPlaylist: (name) => playlists.create(name),
      notify: (x) => notices.push(x),
      publishDraft: (x) => drafts.push(x),
      changed: () => undefined,
      playlistsChanged: () => undefined,
      open: () => undefined,
      search: d.service.search,
      queue: d.service.queueMatched,
      ...more,
    });
    hook = imports.downloaded;
    return imports;
  };
  /** Reads the file and starts its import, looking on YouTube or not. */
  const start = async (search = true): Promise<void> => {
    await command('import.chooseFile');
    const draft = drafts.at(-1);
    if (!draft) throw new Error('no draft');
    await command('import.start', { token: draft.token, mapping: draft.csv?.mapping, search });
  };
  /** The query of every search yt-dlp ran, in order. */
  const asked = (): string[] => {
    const log = join(home, 'fake-yt-dlp.log');
    if (!existsSync(log)) return [];
    return readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .filter((l) => l.split(' ')[1] === 'search')
      .map((l) => l.slice(l.indexOf(' -- ytsearch10:') + ' -- ytsearch10:'.length));
  };
  const items = (sessionId: string) =>
    d.sqlite
      .prepare(
        `SELECT i.status, c.url FROM import_items i
         LEFT JOIN match_candidates c ON c.id = i.chosen_candidate_id
         WHERE i.session_id = ? ORDER BY i.position`,
      )
      .all(sessionId) as { status: string; url: string | null }[];
  return {
    d,
    planned,
    searches,
    notices,
    launch,
    start,
    asked,
    items,
    repo: new PlaylistRepo(d.sqlite),
  };
}

const count = (planned: { verdict: string }[], v: string) =>
  planned.filter((p) => p.verdict === v).length;

describe('an import looked for on YouTube', () => {
  it('classifies the 200-track CSV as planned, in order, with ghosts, resuming across a quit', async () => {
    const s = setup(songs(200, 3), { deno: true });
    const first = s.launch();
    await s.start();
    // Quit partway: the next launch carries on where this one stopped.
    await waitFor(() => {
      expect(first.list()[0]?.pending).toBeLessThan(150);
    });
    first.stop();
    const imports = s.launch();
    await imports.resume();

    const [row] = imports.list();
    expect(row).toMatchObject({
      name: 'Road Trip',
      status: 'done',
      total: 200,
      pending: 0,
      owned: count(s.planned, 'owned'),
      auto: count(s.planned, 'auto'),
      review: count(s.planned, 'review'),
      missing: count(s.planned, 'not_found'),
      downloaded: 0,
    });
    expect([row?.owned, row?.auto, row?.review, row?.missing]).toEqual([20, 77, 52, 51]);
    const id = row?.id ?? '';
    expect(s.items(id)).toEqual(
      s.planned.map((p) => ({
        status: p.verdict,
        url: p.chosen === null ? null : watchUrl(p.chosen),
      })),
    );
    // Review items keep their candidates and why each scored as it did, for 3.3's queue.
    const review = s.d.sqlite
      .prepare(
        `SELECT c.explain_json FROM match_candidates c JOIN import_items i
           ON i.id = c.import_item_id WHERE i.session_id = ? AND i.status = 'review'`,
      )
      .pluck()
      .all(id) as string[];
    expect(review.length).toBeGreaterThanOrEqual(52);
    for (const e of review)
      expect(JSON.parse(e) as unknown).toMatchObject({
        parts: expect.any(Array) as unknown,
        query: expect.any(String) as unknown,
      });

    // The playlist is the file's order: owned songs are tracks, the rest ghosts.
    const p = s.repo.get(row?.playlistId ?? 0);
    expect(p?.trackIds.map((t) => t !== null)).toEqual(s.planned.map((x) => x.verdict === 'owned'));
    expect(p?.ghosts.map((g) => g?.title ?? null)).toEqual(
      s.planned.map((x) => (x.verdict === 'owned' ? null : x.song.title)),
    );

    // Each query was asked once, but the one the quit cut short; every run is a Network
    // Activity row, and so is the cut one if its token was taken before yt-dlp started.
    const planned = s.planned.reduce((n, x) => n + x.searches, 0);
    const ran = s.asked();
    expect(ran.length - new Set(ran).size).toBeLessThanOrEqual(1);
    expect(new Set(ran).size).toBe(planned);
    expect(s.d.rows.length - ran.length).toBeGreaterThanOrEqual(0);
    expect(s.d.rows.length - ran.length).toBeLessThanOrEqual(1);

    // The same file again: every answer comes from match_cache; only the empty ones, never
    // cached, are asked again.
    await s.start();
    await imports.resume();
    const empty = [...new Set(ran)].filter((q) => !(q in s.searches)).length;
    expect(empty).toBeGreaterThan(0);
    expect(s.asked()).toHaveLength(ran.length + empty);
    expect(imports.list()[0]).toMatchObject({ status: 'done', auto: 77, review: 52 });

    // "Download matched songs" queues them in the playlist's order, each its own song.
    await s.d.set('downloads.paused', true);
    await command('import.download', { id });
    expect(s.d.jobs().map((j) => j.url)).toEqual(
      s.planned.flatMap((x) => (x.verdict === 'auto' && x.chosen ? [watchUrl(x.chosen)] : [])),
    );
    expect(s.d.jobs().every((j) => j.status === 'queued')).toBe(true);
  }, 180_000);

  it('waits offline, says so once, and carries on when asked', async () => {
    const s = setup(songs(3, 3));
    const imports = s.launch();
    await s.d.set('network.offline', true);
    await s.start();
    await imports.resume();
    expect(imports.list()[0]).toMatchObject({ status: 'searching', pending: 2 });
    expect(s.notices.map((n) => n.messageKey)).toEqual(['notice.import.offline']);
    expect(s.asked()).toEqual([]);
    await s.d.set('network.offline', false);
    await imports.search();
    expect(imports.list()[0]).toMatchObject({ status: 'done', owned: 1, auto: 1, review: 1 });
  });

  it('without the search, the songs it lacks are not found and nothing is asked', async () => {
    const s = setup(songs(3, 3));
    const imports = s.launch();
    await s.start(false);
    await imports.resume();
    expect(imports.list()[0]).toMatchObject({ status: 'done', owned: 1, missing: 2 });
    expect(s.asked()).toEqual([]);
    expect(await dispatch('import.download', { id: imports.list()[0]?.id }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'IMPORT_NOTHING_MATCHED' },
    });
  });

  it.skipIf(!ffmpegDir)('downloads a matched song into its ghost row', async () => {
    const s = setup(songs(3, 3), { deno: true });
    const imports = s.launch();
    await s.start();
    await imports.resume();
    const [row] = imports.list();
    expect(row).toMatchObject({ owned: 1, auto: 1, review: 1 });
    await command('import.download', { id: row?.id });
    await s.d.settle();
    await waitFor(() => {
      expect(imports.list()[0]).toMatchObject({ auto: 0, downloaded: 1 });
    });
    const p = s.repo.get(row?.playlistId ?? 0);
    expect(p?.trackIds.map((t) => t !== null)).toEqual([true, true, false]);
    // The track remembers which import item brought it, and how well it matched.
    expect(
      s.d.sqlite
        .prepare(
          `SELECT ts.source_id, ts.match_score IS NOT NULL AS scored, i.position
           FROM track_sources ts JOIN import_items i ON i.id = ts.import_item_id`,
        )
        .all(),
    ).toEqual([{ source_id: 'nusic-match', scored: 1, position: 2 }]); // positions count from 1
    // Asked again, it's in the library: the next import of it is owned, with nothing to fetch.
    await s.start();
    await imports.resume();
    expect(imports.list()[0]).toMatchObject({ owned: 2, auto: 0, review: 1 });
  });
});
