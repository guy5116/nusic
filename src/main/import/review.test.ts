// The review queue on a real SQLite database (phase-3 §3.3): a pasted list is imported and
// searched through an injected search, then its songs are accepted, picked over, skipped, searched
// again and accepted or skipped in bulk. Channel trust moves only with accepts and passed-over
// picks, every decision can be undone, and no remote thumbnail URL reaches the UI.
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { inProcessParser, songRecord } from '../../../tests/fixtures/imports';
import { songs } from '../../../tests/fixtures/playlists';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok } from '../../shared/result';
import { dispatch } from '../commands/dispatcher';
import { openDatabase } from '../db/database';
import type { Found } from '../downloads/candidates';
import { readsHere } from '../db/reader';
import { createPlaylists } from '../library/playlist-service';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { registerUndo, UndoLog } from '../library/undo';
import { createParser } from './parser';
import { createReview, type ReviewDeps } from './review';
import { createImports } from './sessions';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });

const found = (id: string, title: string, o: Partial<Found> = {}): Found => ({
  id: id.padEnd(11, '_'),
  title,
  channel: 'Somebody',
  channelId: `UC-${id}`,
  durationS: 200,
  artTrack: false,
  artists: [],
  tail: null,
  verified: false,
  thumbnail: `https://i.ytimg.com/vi/${id}/hq720.jpg`,
  ...o,
});
const art = (id: string, title: string, artist: string, channelId: string): Found =>
  found(id, title, { artTrack: true, artists: [artist], channel: `${artist} - Topic`, channelId });

/** What YouTube "has" for each song, by its lowercased title in the query. */
const PAGES: [string, Found[]][] = [
  [
    'golden harbor',
    [
      art('harborArt', 'Golden Harbor', 'Kite Club', 'UCtopic'),
      found('harborVid', 'Kite Club - Golden Harbor (Official Video)', {
        channel: 'Kite Club',
        channelId: 'UCkite',
        verified: true,
      }),
      art('harborLive', 'Golden Harbor (Live)', 'Kite Club', 'UClive'),
    ],
  ],
  ['velvet orbit', [art('orbitArt', 'Velvet Orbit', 'Low Tide', 'UCtide')]],
  ['paper lantern studio', [art('lanternArt', 'Paper Lantern', 'Nobody Known', 'UCnobody')]],
  ['paper lantern', [art('lanternK', 'Paper Lantern (Karaoke Version)', 'Sing Along', 'UCsing')]],
  ['harbor lights', [art('lightsArt', 'Harbor Lights', 'Kite Club', 'UCkite')]],
];
const LIST = [
  'Kite Club - Golden Harbor',
  'Low Tide - Velvet Orbit',
  'Nobody Known - Paper Lantern',
  'Paper Moon', // no artist: not searched
].join('\n');

async function setup(more: Partial<ReviewDeps> = {}) {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-review-')));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
  new LibraryRepo(db).applyBatch(1, songs(2, 3).map(songRecord), 1);
  const notices: EventPayload<'app.notice'>[] = [];
  const notify = (n: EventPayload<'app.notice'>): void => {
    notices.push(n);
  };
  const playlists = createPlaylists({
    sqlite: db,
    reads: readsHere(db),
    upNext: () => [],
    confirm: () => Promise.resolve(true),
    saveFile: () => Promise.resolve(null),
    pickFolder: () => Promise.resolve(null),
    notify,
    onChanged: () => undefined,
    open: () => undefined,
  });
  const asked: string[] = [];
  const search = (q: string) => {
    asked.push(q);
    const page = PAGES.find(([t]) => q.toLowerCase().includes(t));
    return Promise.resolve(ok(page?.[1] ?? []));
  };
  const queued: string[][] = [];
  let draft: string | null = null;
  const imports = createImports({
    sqlite: db,
    parse: createParser(inProcessParser, 20_000),
    pickFile: () => Promise.resolve(null),
    createPlaylist: (name) => playlists.create(name),
    notify,
    publishDraft: (d) => {
      draft = d?.token ?? null;
    },
    changed: () => undefined,
    playlistsChanged: () => undefined,
    open: () => undefined,
    search,
    queue: (urls) => {
      queued.push(urls);
      return Promise.resolve(ok(undefined));
    },
  });
  const undoLog = new UndoLog(db, Date.now);
  const thumbsAsked: string[] = [];
  const previews: [string, number | null][] = [];
  const review = createReview({
    sqlite: db,
    search,
    thumbnail: (url) => {
      thumbsAsked.push(url);
      return Promise.resolve(`nusic-media://thumb/${'a'.repeat(64)}/jpg`);
    },
    preview: (id, s) => {
      previews.push([id, s]);
      return Promise.resolve(ok(undefined));
    },
    undoLog,
    notify,
    changed: () => undefined,
    playlistsChanged: () => undefined,
    ...more,
  });
  registerUndo(undoLog, notify, {
    playlist_edit: () => undefined,
    playlist_delete: () => undefined,
    tag_edit: () => undefined,
    file_move: () => undefined,
    library_remove: () => undefined,
    trash: () => undefined,
    doctor_ignore: () => undefined,
    remux: () => undefined,
    history_import: () => undefined,
    review: (e) => {
      review.undo(e.payload);
    },
  });
  await run('import.pasteList', { text: LIST });
  await run('import.start', { token: draft, search: true });
  await imports.resume();
  await waitFor(() => {
    expect(imports.list()[0]?.status).toBe('done');
  });
  const session = imports.list()[0]?.id ?? '';
  const playlistId = imports.list()[0]?.playlistId ?? 0;
  /** The queue's songs by title, with their status and best score. */
  const queue = () => review.list(null).rows.map((r) => [r.title, r.status, r.score]);
  const item = (title: string) => {
    const row = review.list(null).rows.find((r) => r.title === title);
    const it = row && review.item(row.id);
    if (!it) throw new Error(`not waiting: ${title}`);
    return it;
  };
  const status = (title: string): unknown =>
    db
      .prepare(`SELECT status FROM import_items WHERE json_extract(raw_json, '$.title') = ?`)
      .pluck()
      .get(title);
  const trust = (): Record<string, [number, number]> =>
    Object.fromEntries(
      (
        db.prepare('SELECT channel_id, accepted, rejected FROM channel_trust').all() as {
          channel_id: string;
          accepted: number;
          rejected: number;
        }[]
      ).map((r) => [r.channel_id, [r.accepted, r.rejected]]),
    );
  const ghosts = (): (number | null)[] => new PlaylistRepo(db).get(playlistId)?.trackIds ?? [];
  return {
    db,
    review,
    imports,
    session,
    notices,
    asked,
    queued,
    thumbsAsked,
    previews,
    queue,
    item,
    status,
    trust,
    ghosts,
  };
}

async function run(id: string, args: unknown) {
  const r = await dispatch(id, args, 'menu');
  if (!r.ok) throw new Error(`${id}: ${r.error.code}`);
  return r;
}

describe('the review queue', () => {
  it('lists what the matcher sent to review and what it didn’t find, in the import’s order', async () => {
    const s = await setup();
    expect(s.queue()).toEqual([
      ['Golden Harbor', 'review', 1],
      ['Velvet Orbit', 'review', 1],
      ['Paper Lantern', 'not_found', 0], // only a karaoke version: shown, scored 0
      ['Paper Moon', 'not_found', null],
    ]);
    expect(s.review.list(s.session).total).toBe(4);
    expect(s.review.list('no-such-session')).toEqual({ rows: [], total: 0 });

    const harbor = s.item('Golden Harbor');
    expect(harbor).toMatchObject({ artists: ['Kite Club'], query: 'Kite Club golden harbor' });
    expect(harbor.candidates.map((c) => [c.title, c.kind])).toEqual([
      ['Golden Harbor', 'song'],
      ['Kite Club - Golden Harbor (Official Video)', 'video'],
      ['Golden Harbor (Live)', 'song'],
    ]);
    expect(harbor.candidates[2]?.explain.variants).toEqual([{ marker: 'live', side: 'candidate' }]);
    // Remote thumbnails stay in main: the UI gets them through the image cache only.
    expect(JSON.stringify(harbor)).not.toContain('ytimg');
    const thumbs = await s.review.thumbs(harbor.id);
    expect(thumbs.map((t) => t.thumb)).toEqual(
      Array(3).fill(`nusic-media://thumb/${'a'.repeat(64)}/jpg`),
    );
    await s.review.thumbs(harbor.id);
    expect(s.thumbsAsked).toEqual([
      'https://i.ytimg.com/vi/harborArt/hq720.jpg',
      'https://i.ytimg.com/vi/harborVid/hq720.jpg',
      'https://i.ytimg.com/vi/harborLive/hq720.jpg',
    ]);
  });

  it('accepts a pick, credits its channel, debits the passed-over one, and undoes', async () => {
    const s = await setup();
    const harbor = s.item('Golden Harbor');
    const [top, video] = harbor.candidates;
    if (!top || !video) throw new Error('candidates');
    await run('matches.accept', { item: harbor.id, candidate: video.id });
    expect(s.status('Golden Harbor')).toBe('auto');
    expect(s.trust()).toEqual({ UCkite: [1, 0], UCtopic: [0, 1] });
    expect(s.queue().map(([t]) => t)).toEqual(['Velvet Orbit', 'Paper Lantern', 'Paper Moon']);
    // Accepted, it downloads with the session's matched songs (ADR-164).
    await run('import.download', { id: s.session });
    expect(s.queued).toEqual([[`https://www.youtube.com/watch?v=harborVid__`]]);
    // Decided, it can't be decided again.
    expect(await dispatch('matches.skip', { item: harbor.id }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'REVIEW_GONE' },
    });

    await run('edit.undo', {});
    expect(s.status('Golden Harbor')).toBe('review');
    expect(s.trust()).toEqual({ UCkite: [0, 0], UCtopic: [0, 0] });
    expect(s.notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.review' });

    // The matcher's own pick debits no one.
    await run('matches.accept', { item: harbor.id, candidate: top.id });
    expect(s.trust()).toMatchObject({ UCtopic: [1, 0] });
  });

  it('owns a pick the library has, filling its ghost row', async () => {
    const s = await setup();
    const trackId = s.db.prepare('SELECT min(id) FROM tracks').pluck().get() as number;
    s.db
      .prepare(`INSERT INTO track_sources (track_id, kind, source_id) VALUES (?, 'youtube', ?)`)
      .run(trackId, 'orbitArt___');
    expect(s.ghosts()).toEqual([null, null, null, null]);
    const orbit = s.item('Velvet Orbit');
    await run('matches.accept', { item: orbit.id, candidate: orbit.candidates[0]?.id });
    expect(s.status('Velvet Orbit')).toBe('owned');
    expect(s.ghosts()).toEqual([null, trackId, null, null]);
  });

  it('skips a song, which stays a ghost row, and skips every song not found at once', async () => {
    const s = await setup();
    await run('matches.skip', { item: s.item('Velvet Orbit').id });
    expect(s.status('Velvet Orbit')).toBe('skipped');
    expect(s.trust()).toEqual({}); // a skip says nothing about a channel
    await run('matches.skipNotFound', { session: s.session });
    expect(s.queue().map(([t]) => t)).toEqual(['Golden Harbor']);
    expect(s.notices.at(-1)).toMatchObject({
      messageKey: 'notice.review.skipped',
      params: { count: 2 },
      undo: expect.any(Number) as number,
    });
    expect(s.ghosts()).toEqual([null, null, null, null]);
    await run('edit.undo', {});
    expect(s.queue().map(([t]) => t)).toEqual(['Golden Harbor', 'Paper Lantern', 'Paper Moon']);
    await run('matches.skipNotFound', { session: null });
    await run('matches.skipNotFound', { session: null });
    expect(s.notices.at(-1)).toMatchObject({ messageKey: 'notice.review.noneNotFound' });
  });

  it('accepts every song at or above a score, never a rejected candidate, in one undo', async () => {
    const s = await setup();
    await run('matches.acceptAbove', { min: 0.5, session: s.session });
    expect(s.queue().map(([t]) => t)).toEqual(['Paper Lantern', 'Paper Moon']);
    expect(s.notices.at(-1)).toMatchObject({
      messageKey: 'notice.review.accepted',
      params: { count: 2 },
    });
    expect(s.trust()).toEqual({ UCtopic: [1, 0], UCtide: [1, 0] });
    await run('edit.undo', {});
    expect(s.queue()).toHaveLength(4);
    expect(s.trust()).toEqual({ UCtopic: [0, 0], UCtide: [0, 0] });
    await run('matches.acceptAbove', { min: 1, session: 'no-such-session' });
    expect(s.notices.at(-1)).toMatchObject({ messageKey: 'notice.review.noneAbove' });
  });

  it('searches again in the user’s words, scored against the song, with channel trust', async () => {
    const s = await setup();
    // A channel passed over four times more than it was accepted loses the full 0.15 (ADR-163).
    s.db
      .prepare(
        `INSERT INTO channel_trust (channel_id, name, accepted, rejected, updated_at)
         VALUES ('UCkite', 'Kite Club', 0, 4, 0)`,
      )
      .run();
    const moon = s.item('Paper Moon');
    expect(moon.candidates).toEqual([]);
    await run('matches.search', { item: moon.id, query: '  kite club harbor lights ' });
    expect(s.asked.at(-1)).toBe('kite club harbor lights');
    const again = s.item('Paper Moon');
    expect(again.candidates.map((c) => c.title)).toEqual(['Harbor Lights']);
    expect(again.candidates[0]?.explain.distrust).toBe(0.15);
    // "Paper Moon" isn't "Harbor Lights": it stays not found, still in the queue.
    expect(again.status).toBe('not_found');
    expect(await dispatch('matches.search', { item: moon.id, query: 'zzz' }, 'menu')).toEqual(
      err('REVIEW_NOTHING', 'error.review.nothing'),
    );
    expect(s.item('Paper Moon').candidates).toHaveLength(1); // a miss keeps what was there
  });

  it('never accepts on its own: a corroborated hit found again goes to review', async () => {
    const s = await setup();
    // A length that agrees corroborates (matching.md §5): the matcher would have taken this one.
    s.db
      .prepare(
        `UPDATE import_items SET raw_json = json_set(raw_json, '$.durationMs', 200000)
         WHERE json_extract(raw_json, '$.title') = 'Paper Lantern'`,
      )
      .run();
    const lantern = s.item('Paper Lantern');
    await run('matches.search', { item: lantern.id, query: 'nobody known paper lantern studio' });
    const again = s.item('Paper Lantern');
    expect(again.status).toBe('review');
    expect(again.candidates.map((c) => c.title)).toEqual(['Paper Lantern']);
    expect(again.candidates[0]?.score).toBeGreaterThanOrEqual(0.86); // above auto (ADR-167)
    expect(again.candidates[0]?.explain.corroborated).toBe('duration');
  });

  it('undoes nothing once the song moved on, and an owned accept leaves no undo', async () => {
    const s = await setup();
    const harbor = s.item('Golden Harbor');
    await run('matches.accept', { item: harbor.id, candidate: harbor.candidates[0]?.id });
    s.db.prepare(`UPDATE import_items SET status = 'done' WHERE id = ?`).run(harbor.id); // downloaded
    await run('edit.undo', {});
    expect(s.notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.reviewGone' });
    expect(s.status('Golden Harbor')).toBe('done');
    expect(s.trust()).toEqual({ UCtopic: [1, 0] });

    s.db
      .prepare(`INSERT INTO track_sources (track_id, kind, source_id) VALUES (?, 'youtube', ?)`)
      .run(s.db.prepare('SELECT min(id) FROM tracks').pluck().get(), 'orbitArt___');
    const orbit = s.item('Velvet Orbit');
    await run('matches.accept', { item: orbit.id, candidate: orbit.candidates[0]?.id });
    await run('edit.undo', {});
    expect(s.notices.at(-1)).toMatchObject({ messageKey: 'notice.undo.nothing' });
    expect(s.status('Velvet Orbit')).toBe('owned');
  });

  it('drops an import whose playlist the user deleted', async () => {
    const s = await setup();
    const playlist = s.imports.list()[0]?.playlistId;
    s.db.prepare('DELETE FROM playlists WHERE id = ?').run(playlist);
    expect(s.review.list(null)).toEqual({ rows: [], total: 0 });
    await run('matches.skipNotFound', { session: null });
    expect(s.status('Paper Moon')).toBe('not_found');
  });

  it('previews a candidate by the video main stored, never one the UI names', async () => {
    const s = await setup();
    const harbor = s.item('Golden Harbor');
    await run('matches.preview', { candidate: harbor.candidates[1]?.id });
    expect(s.previews).toEqual([['harborVid__', 200]]);
    expect(await dispatch('matches.preview', { candidate: 999_999 }, 'menu')).toMatchObject({
      ok: false,
    });
    expect(await dispatch('matches.preview', { candidate: 'harborVid__' }, 'menu')).toMatchObject({
      ok: false,
      error: { code: 'CMD_INVALID_ARGS' },
    });
  });
});
