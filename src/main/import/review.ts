// The review queue (phase-3 §3.3): the songs an import couldn't match with confidence, those the
// matcher sent to review and those it didn't find, with the candidates it scored. The user accepts
// one (it then downloads with the session's matched songs, ADR-164), searches again with words of
// their own, or skips the song; it stays a ghost row. Accepting and passing over the matcher's
// pick update channel trust (ADR-163), which stays on this machine. Every decision can be undone.
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import { ImportItemSchema } from '../../shared/playlist-import';
import {
  ExplainSchema,
  NO_EXPLAIN,
  REVIEW_LISTED,
  type ReviewItem,
  type ReviewList,
} from '../../shared/review';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import { cleanQuery, type Found } from '../downloads/candidates';
import type { ReviewUndo, UndoLog } from '../library/undo';
import { titleKey } from './match';
import {
  classify,
  distrustOf,
  KEPT,
  ranked,
  score,
  sourceOf,
  THRESHOLDS,
  type Scored,
  type Thresholds,
} from './matcher';
import { insertCandidates, json } from './sessions';

/** What the matcher's JSON keeps besides the explanation (insertCandidates). */
const StoredSchema = ExplainSchema.extend({
  channelId: z.string().max(100).nullish().catch(null),
  thumbnail: z.string().max(2000).nullish().catch(null),
});
type Stored = z.infer<typeof StoredSchema>;
const stored = (s: string): Stored =>
  StoredSchema.safeParse(json(s)).data ?? { ...NO_EXPLAIN, channelId: null, thumbnail: null };

const VIDEO = /[?&]v=([A-Za-z0-9_-]{11})$/u;
/** The video a stored watch URL names. */
const videoOf = (url: string): string | null => VIDEO.exec(url)?.[1] ?? null;
/** Remote thumbnails fetched this session, by URL (a failed one is asked again next time). */
const THUMBS_KEPT = 500;

type Waiting = 'review' | 'not_found';
interface Candidate {
  id: number;
  url: string;
  title: string;
  channel: string | null;
  durationMs: number | null;
  kind: string;
  score: number;
  explain: string;
}
/** One decision: the item, what it was, and the candidate it takes (none for a skip). */
interface Decision {
  id: number;
  was: Waiting;
  pick: Candidate | null;
  /** The matcher's pick the user passed over (ADR-173). */
  passed: Candidate | null;
}

export interface ReviewDeps {
  sqlite: Database.Database;
  /** YouTube's candidates for a query: the downloads service's search, its cache and budget. */
  search?: (query: string, signal: AbortSignal) => Promise<Result<Found[]>>;
  /** A remote thumbnail through the image cache: its `nusic-media://thumb/…` URL, or null. */
  thumbnail?: (url: string) => Promise<string | null>;
  /** A 15-second clip of this video on the preview deck (ADR-143). */
  preview?: (videoId: string, durationS: number | null) => Promise<Result<void>>;
  thresholds?: () => Thresholds;
  undoLog?: UndoLog;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Items changed: the import and review views ask again. */
  changed: () => void;
  /** A ghost row became its track. */
  playlistsChanged: () => void;
  now?: () => number;
}

export interface Review {
  list(session: string | null): ReviewList;
  item(id: number): ReviewItem | null;
  /** Each candidate's thumbnail, cached; null where there is none. */
  thumbs(id: number): Promise<{ id: number; thumb: string | null }[]>;
  /** `edit.undo` of a review decision. */
  undo(p: ReviewUndo): void;
  stop(): void;
}

export function createReview(deps: ReviewDeps): Review {
  const { sqlite } = deps;
  const now = deps.now ?? Date.now;
  const thresholds = (): Thresholds => deps.thresholds?.() ?? THRESHOLDS;
  const quit = new AbortController();

  // Waiting items of sessions whose playlist still exists, in each import's order (ADR-171).
  const WAITING = `i.status IN ('review', 'not_found') AND s.playlist_id IS NOT NULL
    AND (@session IS NULL OR i.session_id = @session)`;
  const TOP = `(SELECT c.id FROM match_candidates c WHERE c.import_item_id = i.id ORDER BY c.id
    LIMIT 1)`;
  const q = {
    list: sqlite.prepare(
      `SELECT i.id, i.session_id AS session, i.raw_json AS raw, i.status,
         (SELECT score FROM match_candidates WHERE id = ${TOP}) AS score
       FROM import_items i JOIN import_sessions s ON s.id = i.session_id
       WHERE ${WAITING} ORDER BY s.created_at, s.rowid, i.position LIMIT ${String(REVIEW_LISTED)}`,
    ),
    count: sqlite
      .prepare(
        `SELECT count(*) FROM import_items i JOIN import_sessions s ON s.id = i.session_id
         WHERE ${WAITING}`,
      )
      .pluck(),
    item: sqlite.prepare(
      `SELECT i.id, i.session_id AS session, s.name AS sessionName, i.raw_json AS raw, i.status
       FROM import_items i JOIN import_sessions s ON s.id = i.session_id
       WHERE i.id = @id AND ${WAITING}`,
    ),
    candidates: sqlite.prepare(
      `SELECT id, url, title, channel, duration_ms AS durationMs, result_type AS kind, score,
         explain_json AS explain FROM match_candidates WHERE import_item_id = ? ORDER BY id`,
    ),
    candidate: sqlite.prepare(
      'SELECT url, duration_ms AS durationMs FROM match_candidates WHERE id = ?',
    ),
    /** Every waiting item's best candidate at or above a score, for "Accept all" (ADR-175). */
    above: sqlite.prepare(
      `SELECT i.id, i.status, c.id AS cid, c.url, c.title, c.channel, c.duration_ms AS durationMs,
         c.result_type AS kind, c.score, c.explain_json AS explain
       FROM import_items i JOIN import_sessions s ON s.id = i.session_id
       JOIN match_candidates c ON c.id = ${TOP}
       WHERE ${WAITING} AND c.score >= @min AND c.score > 0`,
    ),
    notFound: sqlite
      .prepare(
        `SELECT i.id FROM import_items i JOIN import_sessions s ON s.id = i.session_id
         WHERE ${WAITING} AND i.status = 'not_found'`,
      )
      .pluck(),
    set: sqlite.prepare(
      'UPDATE import_items SET status = ?, chosen_candidate_id = ?, track_id = ? WHERE id = ?',
    ),
    revert: sqlite.prepare(
      `UPDATE import_items SET status = ?, chosen_candidate_id = NULL
       WHERE id = ? AND status = ? AND chosen_candidate_id IS ?`,
    ),
    known: sqlite
      .prepare(`SELECT track_id FROM track_sources WHERE kind = 'youtube' AND source_id = ?`)
      .pluck(),
    fill: sqlite.prepare(
      `UPDATE playlist_items SET track_id = @track, ghost_json = NULL, ghost_reason = NULL
       WHERE playlist_id = (SELECT s.playlist_id FROM import_items i
                            JOIN import_sessions s ON s.id = i.session_id WHERE i.id = @item)
         AND track_id IS NULL AND ghost_reason = 'unmatched'
         AND json_extract(ghost_json, '$.item') = @item`,
    ),
    trust: sqlite.prepare(
      `INSERT INTO channel_trust (channel_id, name, accepted, rejected, updated_at)
       VALUES (@id, @name, max(0, @plus), max(0, @minus), @at)
       ON CONFLICT(channel_id) DO UPDATE SET accepted = max(0, accepted + @plus),
         rejected = max(0, rejected + @minus), name = coalesce(nullif(@name, ''), name),
         updated_at = @at`,
    ),
    trustAll: sqlite.prepare('SELECT channel_id AS id, accepted, rejected FROM channel_trust'),
    status: sqlite.prepare('SELECT status FROM import_items WHERE id = ?').pluck(),
    drop: sqlite.prepare('DELETE FROM match_candidates WHERE import_item_id = ?'),
    verdict: sqlite.prepare('UPDATE import_items SET status = ? WHERE id = ?'),
  };

  /** Channel trust (ADR-163): +1 or −1 accepted or rejected, never below 0. */
  const credit = (id: string, name: string, plus: number, minus: number): void => {
    q.trust.run({ id, name, plus, minus, at: now() });
  };
  /** The channel a candidate's decision credits or debits, if YouTube named one. */
  const channelOf = (c: Candidate | null): string | null =>
    c ? (stored(c.explain).channelId ?? null) : null;

  /**
   * Decisions in one transaction (ADR-173): a pick whose video the library has is owned and fills
   * its ghost row; any other pick waits as `auto` for "Download matched songs"; no pick is a skip.
   * Trust moves for each pick and each matcher's pick passed over, and one undo entry covers
   * everything that can be put back. Returns how many changed, and the undo entry's ID.
   */
  const decide = sqlite.transaction(
    (ds: readonly Decision[], to: 'auto' | 'skipped'): { count: number; undo: number | null } => {
      const undo: ReviewUndo['items'] = [];
      let filled = false;
      for (const d of ds) {
        const video = d.pick && videoOf(d.pick.url);
        const own = video ? (q.known.get(video) as number | undefined) : undefined;
        const plus = channelOf(d.pick);
        const minus = channelOf(d.passed);
        if (plus) credit(plus, d.pick?.channel ?? '', 1, 0);
        if (minus) credit(minus, d.passed?.channel ?? '', 0, 1);
        if (own) {
          // Already in the library (§1 step 1): owned, and not undone (its row is the track now).
          q.set.run('owned', d.pick?.id ?? null, own, d.id);
          filled = q.fill.run({ item: d.id, track: own }).changes > 0 || filled;
          continue;
        }
        q.set.run(to, d.pick?.id ?? null, null, d.id);
        undo.push([d.id, d.was, d.pick?.id ?? null, plus, minus]);
      }
      if (filled) deps.playlistsChanged();
      let entry: number | null = null;
      if (undo.length > 0 && deps.undoLog) {
        deps.undoLog.push({ kind: 'review', payload: { to, items: undo } });
        entry = deps.undoLog.newest();
      }
      return { count: ds.length, undo: entry };
    },
  );

  const undo = sqlite.transaction((p: ReviewUndo): number => {
    let n = 0;
    for (const [id, was, pick, plus, minus] of p.items) {
      // Only what is still as the decision left it: not downloaded, decided again or deleted.
      if (q.revert.run(was, id, p.to, pick).changes === 0) continue;
      n++;
      if (plus) credit(plus, '', -1, 0);
      if (minus) credit(minus, '', 0, -1);
    }
    return n;
  });

  /** A waiting item and its candidates, best first; null when it isn't waiting any more. */
  function waiting(id: number) {
    const row = q.item.get({ session: null, id }) as
      | { id: number; session: string; sessionName: string; raw: string; status: Waiting }
      | undefined;
    const parsed = row && ImportItemSchema.safeParse(json(row.raw));
    if (!row || !parsed?.success) return null;
    return { row, entry: parsed.data, candidates: q.candidates.all(id) as Candidate[] };
  }

  const changed = (): void => {
    deps.changed();
  };

  onMainCommand('matches.accept', ({ item, candidate }) => {
    const w = waiting(item);
    const pick = w?.candidates.find((c) => c.id === candidate);
    if (!w || !pick) return err('REVIEW_GONE', 'error.review.gone');
    const top = w.candidates[0] ?? null;
    // Passing over the matcher's pick for another channel's counts against that channel; a
    // song it didn't find had no pick (ADR-173).
    const passed =
      w.row.status === 'review' && top && top.id !== pick.id && channelOf(top) !== channelOf(pick)
        ? top
        : null;
    decide([{ id: item, was: w.row.status, pick, passed }], 'auto');
    changed();
    return ok({});
  });

  onMainCommand('matches.skip', ({ item }) => {
    const w = waiting(item);
    if (!w) return err('REVIEW_GONE', 'error.review.gone');
    decide([{ id: item, was: w.row.status, pick: null, passed: null }], 'skipped');
    changed();
    return ok({});
  });

  onMainCommand('matches.acceptAbove', ({ min, session }) => {
    const rows = q.above.all({ session, min }) as (Omit<Candidate, 'id'> & {
      id: number;
      status: Waiting;
      cid: number;
    })[];
    const { count, undo: entry } = decide(
      rows.map((r) => ({ id: r.id, was: r.status, pick: { ...r, id: r.cid }, passed: null })),
      'auto',
    );
    deps.notify({
      level: 'info',
      messageKey: count > 0 ? 'notice.review.accepted' : 'notice.review.noneAbove',
      params: { count },
      ...(entry === null ? {} : { undo: entry }),
    });
    if (count > 0) changed();
    return ok({});
  });

  onMainCommand('matches.skipNotFound', ({ session }) => {
    const ids = q.notFound.all({ session }) as number[];
    const { count, undo: entry } = decide(
      ids.map((id) => ({ id, was: 'not_found', pick: null, passed: null })),
      'skipped',
    );
    deps.notify({
      level: 'info',
      messageKey: count > 0 ? 'notice.review.skipped' : 'notice.review.noneNotFound',
      params: { count },
      ...(entry === null ? {} : { undo: entry }),
    });
    if (count > 0) changed();
    return ok({});
  });

  /** New candidates for an item, in place of its old ones; it stays in the queue (ADR-176). */
  const replace = sqlite.transaction((id: number, list: readonly Scored[]): boolean => {
    const status = q.status.get(id);
    if (status !== 'review' && status !== 'not_found') return false;
    q.drop.run(id);
    insertCandidates(sqlite, id, list);
    q.verdict.run(classify(list[0], thresholds()) === 'not_found' ? 'not_found' : 'review', id);
    return true;
  });

  onMainCommand('matches.search', async ({ item, query }) => {
    const w = waiting(item);
    if (!w) return err('REVIEW_GONE', 'error.review.gone');
    const text = cleanQuery(query);
    if (text === '' || !deps.search) return err('FIND_EMPTY', 'error.find.empty');
    const r = await deps.search(text, quit.signal);
    if (!r.ok) return r;
    if (r.value.length === 0) return err('REVIEW_NOTHING', 'error.review.nothing');
    const trust = new Map(
      (q.trustAll.all() as { id: string; accepted: number; rejected: number }[]).map((t) => [
        t.id,
        t,
      ]),
    );
    const src = sourceOf(w.entry);
    const list = ranked(
      r.value.map((f) =>
        score(src, f, {
          distrust: distrustOf(f.channelId === null ? undefined : trust.get(f.channelId)),
          query: text,
        }),
      ),
      thresholds(),
    ).slice(0, KEPT);
    if (!replace(item, list)) return err('REVIEW_GONE', 'error.review.gone');
    changed();
    return ok({});
  });

  onMainCommand('matches.preview', ({ candidate }) => {
    const c = q.candidate.get(candidate) as { url: string; durationMs: number | null } | undefined;
    const video = c && videoOf(c.url);
    if (!c || !video || !deps.preview) return err('FIND_UNKNOWN', 'error.find.unknown');
    return deps.preview(video, c.durationMs === null ? null : c.durationMs / 1000);
  });

  const thumbs = new Map<string, Promise<string | null>>();
  function thumbOf(url: string | null | undefined): Promise<string | null> {
    if (!url || !deps.thumbnail) return Promise.resolve(null);
    let p = thumbs.get(url);
    if (!p) {
      p = deps.thumbnail(url);
      thumbs.set(url, p);
      void p.then((v) => v === null && thumbs.delete(url));
      // ponytail: oldest-first eviction, not LRU; enough for one queue's worth of thumbnails.
      if (thumbs.size > THUMBS_KEPT) thumbs.delete(thumbs.keys().next().value ?? '');
    }
    return p;
  }

  return {
    list(session) {
      const rows = (
        q.list.all({ session }) as {
          id: number;
          session: string;
          raw: string;
          status: Waiting;
          score: number | null;
        }[]
      ).flatMap(({ raw, ...r }) => {
        const e = ImportItemSchema.safeParse(json(raw)).data;
        return e ? [{ ...r, title: e.title, artists: e.artists }] : [];
      });
      return { rows, total: q.count.get({ session }) as number };
    },
    item(id) {
      const w = waiting(id);
      if (!w) return null;
      const { row, entry } = w;
      const query = `${entry.artists[0] ?? ''} ${titleKey(entry.title).key}`;
      return {
        id: row.id,
        session: row.session,
        sessionName: row.sessionName,
        status: row.status,
        title: entry.title,
        artists: entry.artists,
        album: entry.album,
        durationMs: entry.durationMs,
        query: cleanQuery(query),
        candidates: w.candidates.map((c) => {
          // The remote thumbnail stays here: the UI gets it through the image cache (thumbs).
          const { channelId: _, thumbnail: __, ...explain } = stored(c.explain);
          return {
            id: c.id,
            title: c.title,
            channel: c.channel,
            durationMs: c.durationMs,
            kind: c.kind === 'song' ? ('song' as const) : ('video' as const),
            score: c.score,
            explain,
          };
        }),
      };
    },
    async thumbs(id) {
      const list = q.candidates.all(id) as Candidate[];
      return Promise.all(
        list.map(async (c) => ({ id: c.id, thumb: await thumbOf(stored(c.explain).thumbnail) })),
      );
    },
    undo(p) {
      const count = undo(p);
      deps.notify({
        level: 'info',
        messageKey: count > 0 ? 'notice.undo.review' : 'notice.undo.reviewGone',
        params: { count },
      });
      if (count > 0) changed();
    },
    stop() {
      quit.abort();
    },
  };
}
