// Linked playlists, followed uploads and provenance (phase-3 §3.6, ADR-210 to ADR-217). A
// playlist imported from Spotify (an import session) or from a YouTube Music, YouTube or
// SoundCloud playlist link (the import sheet) can be linked: while Nusic runs it is read again
// on a jittered schedule and the playlist follows upstream: songs added, removed and moved.
// Each change is one snapshotted, undoable playlist edit; a removal never touches a file. Songs
// added can be downloaded by themselves, never one whose source the user excluded. Following a
// channel's or an artist's uploads is the same with additions only, filtered by length. Every
// read goes through the injected readers: the Spotify client (src/main/net) or a yt-dlp resolve
// under the rate budget, so each is in Network Activity; nothing here reaches the network.
import type Database from 'better-sqlite3';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  FOLLOW_DEPTH,
  linkSite,
  LinkSchema,
  uploadsOf,
  type Link,
  type LinkDiff,
  type LinkInfo,
  type Provenance,
} from '../../shared/linked';
import { MAX_ENTRIES } from '../../shared/import';
import { ITEMS_MAX, type ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import type { Listed, ListedEntry } from '../downloads/service';
import { PlaylistRepo } from '../library/playlists';
import { logger } from '../util/logger';
import { insertItems, json, normalized } from './sessions';

const log = logger('linked');

const HOUR = 3_600_000;
/** Due checks are looked for this often; one runs at a time, so they start a minute apart. */
const TICK_MS = 60_000;
/** After a failed check, the next try. */
const RETRY_MS = HOUR;

export interface LinkedDeps {
  sqlite: Database.Database;
  /** A Spotify list's songs read again, by its session's reference (ADR-183). */
  readList: (ref: string) => Promise<Result<ImportItem[]>>;
  /** A playlist's or channel's entries, through a yt-dlp resolve under the rate budget. */
  listEntries: (url: string, items?: number) => Promise<Result<Listed>>;
  /** Queues links, each its own song, without a dialog or a view. */
  queue: (urls: string[]) => Promise<Result<unknown>>;
  /** Import sessions match the items a check added (sessions.ts). */
  match: () => void;
  /** A new playlist named `name` (or "name 2"…) that came from `origin`; its ID. */
  createPlaylist: (name: string, origin: string) => number;
  /** The song playing, for commands given without one. */
  current: () => number | null;
  /** Opens a link in the user's browser (openExternalSafe); false when it refused it. */
  openExternal: (url: string) => boolean;
  isOffline: () => boolean;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Playlists or a link changed: the sidebar and the playlist's page ask again. */
  changed: () => void;
  open: (view: string) => void;
  now?: () => number;
  random?: () => number;
  tickMs?: number;
}

export interface Linked {
  /** A playlist's link as its page shows it; null when it has no source Nusic can re-check. */
  info(id: number): LinkInfo | null;
  /** Where a downloaded song came from (the provenance panel). */
  provenance(trackId: number): Provenance[];
  /** The song's artists and title: what Find a better source searches for. */
  query(trackId: number): string;
  /** Re-checks a linked playlist now; what changed, or null when it only took its first look. */
  check(id: number): Promise<Result<LinkDiff | null>>;
  /** Starts the schedule. */
  start(): void;
  stop(): void;
}

/** A playlist row as a re-check sees it: the upstream entry it stands for, if known. */
export interface PlanRow {
  id: number;
  key: string | null;
}

/** How a re-check changes the playlist (`plan`). */
export interface Plan {
  /** Upstream's entries in order: the row standing for each, or null when none does. */
  slots: (number | null)[];
  /** Whether each entry is new since the last list: only those are added (ADR-212). */
  fresh: boolean[];
  /** Rows whose entries upstream removed. */
  drop: number[];
  /** Each kept row's new position. An entry added at slot i goes at i + 1. */
  positions: Map<number, number>;
  added: number;
  removed: number;
  moved: number;
}

/** Each key's count. */
function counts(xs: readonly string[]): Map<string, number> {
  const m = new Map<string, number>();
  for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
  return m;
}

/** The longest strictly increasing subsequence's length (patience sorting). */
function lis(xs: readonly number[]): number {
  const tails: number[] = [];
  for (const x of xs) {
    let lo = 0;
    let hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if ((tails[mid] ?? 0) < x) lo = mid + 1;
      else hi = mid;
    }
    tails[lo] = x;
  }
  return tails.length;
}

/**
 * Upstream's list `next` against the last one, `old`, applied to the playlist's `rows` (in their
 * order): each entry takes the first row not yet used with its key, rows whose entries upstream
 * dropped go (never more than it dropped), and every other row (added by hand, or unknown) stays
 * right after the row it followed. Entries are told apart by key and occurrence, so a song listed
 * twice is two entries.
 */
export function plan(
  rows: readonly PlanRow[],
  old: readonly string[],
  next: readonly string[],
): Plan {
  // The diff: each new entry continues the first unused old one with its key, or was added.
  const olds = new Map<string, number[]>();
  old.forEach((k, i) => {
    olds.set(k, [...(olds.get(k) ?? []), i]);
  });
  const from = next.map((k) => olds.get(k)?.shift() ?? -1);
  const kept = from.filter((i) => i >= 0);
  const added = next.length - kept.length;

  const byKey = new Map<string, number[]>();
  for (const r of rows) if (r.key !== null) byKey.set(r.key, [...(byKey.get(r.key) ?? []), r.id]);
  const slots = next.map((k) => byKey.get(k)?.shift() ?? null);
  const before = counts(old);
  const after = counts(next);
  const drop: number[] = [];
  for (const [k, ids] of byKey) {
    const gone = Math.max(0, (before.get(k) ?? 0) - (after.get(k) ?? 0));
    drop.push(...ids.slice(0, gone));
  }

  const positions = new Map<number, number>();
  const slotOf = new Map<number, number>();
  slots.forEach((r, i) => {
    if (r !== null) {
      slotOf.set(r, i);
      positions.set(r, i + 1);
    }
  });
  const dropped = new Set(drop);
  const groups = new Map<number, number[]>();
  let anchor = 0;
  for (const r of rows) {
    if (dropped.has(r.id)) continue;
    const s = slotOf.get(r.id);
    if (s !== undefined) anchor = s + 1;
    else groups.set(anchor, [...(groups.get(anchor) ?? []), r.id]);
  }
  for (const [a, ids] of groups)
    ids.forEach((id, k) => positions.set(id, a + (k + 1) / (ids.length + 1)));
  return {
    slots,
    fresh: from.map((i) => i < 0),
    drop,
    positions,
    added,
    removed: old.length - kept.length,
    moved: kept.length - lis(kept),
  };
}

/** An import item's key: its normalized title and artists. */
const itemKey = (title: string, artists: string): string => `${title}\u0001${artists}`;
const entryKey = (e: { kind: string; id: string }): string => `${e.kind}:${e.id}`;

interface Stored {
  name: string;
  kind: string;
  link: Link | null;
  /** Where the playlist came from: its link's source, else its import session's. */
  source: string | null;
  session: { id: string; status: string } | null;
}

export function createLinked(deps: LinkedDeps): Linked {
  const { sqlite } = deps;
  const now = deps.now ?? Date.now;
  const random = deps.random ?? Math.random;
  const repo = new PlaylistRepo(sqlite, now);
  /** Playlists being checked now: their pages say so. */
  const checking = new Set<number>();
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  /** Checks run one at a time, in the order asked. */
  let lane: Promise<unknown> = Promise.resolve();
  let running = 0;

  const st = {
    playlist: sqlite.prepare('SELECT name, kind, link_json AS link FROM playlists WHERE id = ?'),
    session: sqlite.prepare(
      `SELECT id, source_ref AS source, status FROM import_sessions WHERE playlist_id = ?
       ORDER BY created_at DESC, rowid DESC LIMIT 1`,
    ),
    save: sqlite.prepare('UPDATE playlists SET kind = ?, link_json = ? WHERE id = ?'),
    linked: sqlite.prepare(`SELECT id, link_json AS link FROM playlists WHERE kind = 'linked'`),
    following: sqlite
      .prepare(
        `SELECT id FROM playlists WHERE kind = 'linked'
         AND json_extract(link_json, '$.source') = ? AND json_extract(link_json, '$.follow')`,
      )
      .pluck(),
    items: sqlite.prepare(
      `SELECT id, norm_title AS title, norm_artists AS artists, track_id AS trackId
       FROM import_items WHERE session_id = ? AND status != 'removed' ORDER BY position, id`,
    ),
    itemPosition: sqlite.prepare('UPDATE import_items SET position = ? WHERE id = ?'),
    itemRemoved: sqlite.prepare(`UPDATE import_items SET status = 'removed' WHERE id = ?`),
    matching: sqlite.prepare(`UPDATE import_sessions SET status = 'matching' WHERE id = ?`),
    rows: sqlite.prepare(
      `SELECT id, track_id AS trackId, json_extract(ghost_json, '$.item') AS item,
         json_extract(ghost_json, '$.source.kind') AS kind,
         json_extract(ghost_json, '$.source.id') AS sourceId
       FROM playlist_items WHERE playlist_id = ? ORDER BY position, id`,
    ),
    rowSources: sqlite.prepare(
      `SELECT s.track_id AS trackId, s.kind, s.source_id AS id FROM track_sources s
       WHERE s.track_id IN (SELECT track_id FROM playlist_items WHERE playlist_id = ?)`,
    ),
    dropRow: sqlite.prepare('DELETE FROM playlist_items WHERE id = ?'),
    moveRow: sqlite.prepare('UPDATE playlist_items SET position = ? WHERE id = ?'),
    addRow: sqlite.prepare(
      `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason, position)
       VALUES (?, ?, ?, ?, ?)`,
    ),
    known: sqlite
      .prepare('SELECT track_id FROM track_sources WHERE kind = ? AND source_id = ?')
      .pluck(),
    excluded: sqlite.prepare('SELECT 1 FROM excluded_sources WHERE kind = ? AND source_id = ?'),
    maxPosition: sqlite
      .prepare('SELECT coalesce(max(position), 0) FROM playlist_items WHERE playlist_id = ?')
      .pluck(),
    picks: sqlite.prepare(
      `SELECT i.id, c.url FROM import_items i JOIN match_candidates c ON c.id = i.chosen_candidate_id
       WHERE i.id IN (SELECT value FROM json_each(?)) AND i.status = 'auto' ORDER BY i.position`,
    ),
    excludeRows: sqlite.prepare(
      `UPDATE playlist_items SET ghost_reason = 'excluded'
       WHERE playlist_id = ? AND track_id IS NULL AND json_extract(ghost_json, '$.item') = ?`,
    ),
    query: sqlite
      .prepare(
        `SELECT trim(coalesce((SELECT group_concat(a.name, ' ') FROM track_artists ta
           JOIN artists a ON a.id = ta.artist_id WHERE ta.track_id = t.id AND ta.role = 'primary'),
           '') || ' ' || t.title) FROM tracks t WHERE t.id = ?`,
      )
      .pluck(),
    provenance: sqlite.prepare(
      `SELECT s.kind AS site, s.url, s.match_score AS score, s.tool_version AS toolVersion,
         s.downloaded_at AS downloadedAt, ss.name AS importName, ss.id AS sessionId
       FROM track_sources s
         LEFT JOIN import_items i ON i.id = s.import_item_id
         LEFT JOIN import_sessions ss ON ss.id = i.session_id
       WHERE s.track_id = ? ORDER BY s.rowid`,
    ),
  };

  function linkOf(raw: string | null): Link | null {
    if (raw === null) return null;
    const p = LinkSchema.safeParse(json(raw));
    return p.success ? p.data : null;
  }

  function stored(id: number): Stored | null {
    const p = st.playlist.get(id) as
      { name: string; kind: string; link: string | null } | undefined;
    if (!p) return null;
    const link = linkOf(p.link);
    const s = st.session.get(id) as { id: string; source: string; status: string } | undefined;
    return {
      name: p.name,
      kind: p.kind,
      link,
      source: link?.source ?? s?.source ?? null,
      session: s ? { id: s.id, status: s.status } : null,
    };
  }

  /** Writes a link; `on` decides the kind, so the "don't download again" default follows it. */
  function save(id: number, link: Link): void {
    st.save.run(link.on ? 'linked' : 'manual', JSON.stringify(link), id);
  }

  /** The next check: the playlist's interval, give or take a tenth, so checks spread out. */
  const later = (ms: number): number => Math.round(now() + ms * (0.9 + 0.2 * random()));

  const fail = (code: string, messageKey: string): Result<never> => err(code, messageKey);

  // ---- Spotify lists: the import session's items are the last upstream list ----

  /** Applies a Spotify list read again to its session and playlist, in one transaction. */
  const applyList = sqlite.transaction(
    (id: number, sessionId: string, link: Link, next: ImportItem[]): LinkDiff => {
      const items = st.items.all(sessionId) as {
        id: number;
        title: string;
        artists: string;
        trackId: number | null;
      }[];
      const keyOf = new Map(items.map((i) => [i.id, itemKey(i.title, i.artists)]));
      const keyOfTrack = new Map<number, string>();
      for (const i of items)
        if (i.trackId !== null && !keyOfTrack.has(i.trackId))
          keyOfTrack.set(i.trackId, itemKey(i.title, i.artists));
      const old = items.map((i) => itemKey(i.title, i.artists));
      const nextKeys = next.map((n) => {
        const k = normalized(n);
        return itemKey(k.title, k.artists);
      });
      const rows = (
        st.rows.all(id) as { id: number; trackId: number | null; item: number | null }[]
      ).map((r) => ({
        id: r.id,
        key:
          (r.item !== null ? keyOf.get(r.item) : undefined) ??
          (r.trackId !== null ? keyOfTrack.get(r.trackId) : undefined) ??
          null,
      }));
      const p = plan(rows, old, nextKeys);
      const diff = { added: p.added, removed: p.removed, moved: p.moved, at: now() };
      if (p.added + p.removed + p.moved === 0) return diff;
      repo.sync(id, () => {
        for (const r of p.drop) st.dropRow.run(r);
        for (const [r, pos] of p.positions) st.moveRow.run(pos, r);
        // The items follow upstream too: kept ones take their new places, added ones wait for
        // matching (which adds their rows at those places), removed ones are marked.
        const queue = new Map<string, number[]>();
        items.forEach((i, n) => {
          const k = old[n] ?? '';
          queue.set(k, [...(queue.get(k) ?? []), i.id]);
        });
        const fresh: { item: ImportItem; position: number }[] = [];
        nextKeys.forEach((k, i) => {
          const itemId = queue.get(k)?.shift();
          if (itemId === undefined) fresh.push({ item: next[i] as ImportItem, position: i + 1 });
          else st.itemPosition.run(i + 1, itemId);
        });
        for (const ids of queue.values()) for (const itemId of ids) st.itemRemoved.run(itemId);
        if (fresh.length > 0) {
          const added = insertItems(sqlite, sessionId, fresh);
          st.matching.run(sessionId);
          // Looked at once matched: an excluded match shows as such, and with auto-download on
          // the rest are queued (flushPending).
          link.pending = [...link.pending, ...added].slice(-ITEMS_MAX);
        }
        return true;
      });
      return diff;
    },
  );

  /**
   * Queues links in the background. Refused (the legal notice not accepted yet, no download
   * folder, a tool missing), they wait in the link for its next check, and its page says why.
   */
  async function queueFor(id: number, urls: string[]): Promise<void> {
    if (urls.length === 0) return;
    const r = await deps.queue(urls);
    if (r.ok) return;
    log.warn('a linked playlist’s songs were not queued', r.error.code);
    const link = stored(id)?.link;
    if (!link?.on) return;
    save(id, {
      ...link,
      urls: [...new Set([...link.urls, ...urls])].slice(-MAX_ENTRIES),
      error: r.error.messageKey,
    });
    deps.changed();
  }

  /** Spotify additions once their matching is done: excluded ones marked, the rest downloaded. */
  async function flushPending(): Promise<void> {
    for (const { id } of st.linked.all() as { id: number }[]) {
      try {
        const s = stored(id);
        const link = s?.link;
        if (!s || !link || link.pending.length === 0) continue;
        if (s.session?.status !== 'done') continue; // still matching or searching
        const picks = st.picks.all(JSON.stringify(link.pending)) as { id: number; url: string }[];
        const urls: string[] = [];
        for (const p of picks) {
          const video = /[?&]v=([\w-]{11})/u.exec(p.url)?.[1] ?? '';
          // "Don't download again" holds: the row shows the song as excluded instead.
          if (st.excluded.get('youtube', video) !== undefined) st.excludeRows.run(id, p.id);
          else urls.push(p.url);
        }
        save(id, { ...link, pending: [] });
        deps.changed();
        if (link.auto) await queueFor(id, urls);
      } catch (e) {
        log.error('a linked playlist’s additions were not looked at', e);
      }
    }
  }

  // ---- yt-dlp lists: the link keeps the last upstream order ----

  /** A row for an entry: its track when the library has it, else a ghost that waits for it. */
  function addEntry(id: number, e: ListedEntry, position: number): string | null {
    const trackId = st.known.get(e.kind, e.id) as number | undefined;
    if (trackId !== undefined) {
      st.addRow.run(id, trackId, null, null, position);
      return null;
    }
    const excluded = st.excluded.get(e.kind, e.id) !== undefined;
    const ghost = JSON.stringify({
      title: e.title,
      artists: e.artist ? [e.artist] : [],
      album: null,
      durationMs: e.durationS === null ? null : Math.round(e.durationS * 1000),
      // A download of this source fills the row (manifest.ts `filled`, ADR-212).
      source: { kind: e.kind, id: e.id },
    });
    st.addRow.run(id, null, ghost, excluded ? 'excluded' : 'unmatched', position);
    return excluded ? null : e.url;
  }

  /** Applies a list read again with yt-dlp; the links to download, and what changed. */
  const applyEntries = sqlite.transaction(
    (id: number, link: Link, entries: ListedEntry[]): { diff: LinkDiff; urls: string[] } => {
      const next = entries.map(entryKey);
      const old = link.keys ?? [];
      const urls: string[] = [];
      const known = new Set([...old, ...next]);
      const sources = new Map<number, string[]>();
      for (const s of st.rowSources.all(id) as { trackId: number; kind: string; id: string }[])
        sources.set(s.trackId, [...(sources.get(s.trackId) ?? []), entryKey(s)]);
      const rows = (
        st.rows.all(id) as {
          id: number;
          trackId: number | null;
          kind: string | null;
          sourceId: string | null;
        }[]
      ).map((r) => {
        const own = r.kind !== null && r.sourceId !== null ? `${r.kind}:${r.sourceId}` : null;
        const all = own !== null ? [own] : r.trackId !== null ? (sources.get(r.trackId) ?? []) : [];
        return { id: r.id, key: all.find((k) => known.has(k)) ?? null };
      });
      const p = plan(rows, old, next);
      const diff = { added: p.added, removed: p.removed, moved: p.moved, at: now() };
      if (p.added + p.removed + p.moved > 0)
        repo.sync(id, () => {
          for (const r of p.drop) st.dropRow.run(r);
          for (const [r, pos] of p.positions) st.moveRow.run(pos, r);
          p.slots.forEach((r, i) => {
            const e = entries[i];
            // Only what is new upstream: an entry left out at import, or a row the user took
            // out, stays out.
            if (r !== null || !e || p.fresh[i] !== true) return;
            const url = addEntry(id, e, i + 1);
            if (url !== null) urls.push(url);
          });
          return true;
        });
      return { diff, urls };
    },
  );

  /** A followed channel's new uploads, filtered by length, go at the end, oldest first. */
  const applyUploads = sqlite.transaction(
    (id: number, link: Link, entries: ListedEntry[]): { diff: LinkDiff; urls: string[] } => {
      const seen = new Set(link.keys ?? []);
      const fits = (e: ListedEntry): boolean =>
        e.durationS === null ||
        ((link.minS === null || e.durationS >= link.minS) &&
          (link.maxS === null || e.durationS <= link.maxS));
      // Channels list their newest first.
      const fresh = entries.filter((e) => !seen.has(entryKey(e)) && fits(e)).reverse();
      const urls: string[] = [];
      if (fresh.length > 0)
        repo.sync(id, () => {
          const end = st.maxPosition.get(id) as number;
          fresh.forEach((e, i) => {
            const url = addEntry(id, e, Math.floor(end) + i + 1);
            if (url !== null) urls.push(url);
          });
          return true;
        });
      return { diff: { added: fresh.length, removed: 0, moved: 0, at: now() }, urls };
    },
  );

  /** Tells what a check changed, with Undo. */
  function tell(name: string, diff: LinkDiff, follow: boolean): void {
    const undo = repo.undoLog.newest();
    deps.notify({
      level: 'info',
      messageKey: follow ? 'notice.linked.uploads' : 'notice.linked.synced',
      params: {
        name,
        count: diff.added,
        added: diff.added,
        removed: diff.removed,
        moved: diff.moved,
      },
      ...(undo === null ? {} : { undo }),
    });
  }

  /** One re-check: read upstream, apply, record when the next one is due. */
  async function checkNow(id: number, manual: boolean): Promise<Result<LinkDiff | null>> {
    const refuse = (code: string, messageKey: string): Result<never> => {
      const r = fail(code, messageKey);
      if (manual) told(r);
      return r;
    };
    const s = stored(id);
    if (!s?.link?.on) return refuse('LINK_NOT_LINKED', 'error.linked.notLinked');
    if (deps.isOffline()) return refuse('NET_OFFLINE', 'error.net.offline');
    const site = linkSite(s.link.source);
    if (site === null) return refuse('LINK_UNLINKABLE', 'error.linked.unlinkable');
    const session = s.session;
    if (site === 'spotify' && !session) return refuse('LINK_UNLINKABLE', 'error.linked.unlinkable');
    // Due again in an hour whatever happens below, so nothing can make it read every minute.
    save(id, { ...s.link, nextAt: later(RETRY_MS) });
    checking.add(id);
    deps.changed();
    let outcome: Result<LinkDiff | null>;
    let urls: string[] = [];
    try {
      if (site === 'spotify' && session) {
        // The import is still matching or searching: its items aren't settled yet.
        if (session.status === 'matching' || session.status === 'searching')
          outcome = fail('LINK_BUSY', 'error.linked.busy');
        else {
          const r = await deps.readList(s.link.source);
          const link = stored(id)?.link;
          if (!r.ok) outcome = r;
          else if (!link?.on)
            outcome = ok(null); // unlinked or deleted meanwhile
          else {
            const diff = applyList(id, session.id, link, r.value);
            save(id, link); // its pending items
            outcome = ok(diff);
            if (diff.added > 0) deps.match();
          }
        }
      } else {
        const r = await deps.listEntries(s.link.source, s.link.follow ? FOLLOW_DEPTH : undefined);
        const link = stored(id)?.link;
        if (!r.ok) outcome = r;
        else if (!link?.on) outcome = ok(null);
        else if (!link.follow && r.value.entries.length > MAX_ENTRIES)
          outcome = fail('LINK_TOO_LONG', 'error.linked.tooLong');
        else {
          const next = r.value.entries.map(entryKey);
          if (link.keys === null)
            outcome = ok(null); // its first look: what is there now
          else {
            const done = (link.follow ? applyUploads : applyEntries)(id, link, r.value.entries);
            urls = link.auto ? done.urls : [];
            outcome = ok(done.diff);
          }
          // A channel's list is its newest uploads: those seen before stay seen.
          save(id, {
            ...link,
            keys: link.follow
              ? [...new Set([...next, ...(link.keys ?? [])])].slice(0, MAX_ENTRIES)
              : next,
          });
        }
      }
    } catch (e) {
      log.error('a linked playlist’s check failed', e);
      outcome = fail('LINK_FAILED', 'error.internal');
    } finally {
      checking.delete(id);
    }
    const link = stored(id)?.link;
    let waiting: string[] = [];
    if (link?.on) {
      const offline = !outcome.ok && outcome.error.code === 'NET_OFFLINE';
      // Links a refused download left go with this check's, when it went through.
      if (outcome.ok && link.auto) waiting = link.urls;
      save(id, {
        ...link,
        checkedAt: outcome.ok ? now() : link.checkedAt,
        // Offline: the hour set above. A failure is tried again once in an hour, then at the
        // playlist's own interval (ADR-213).
        nextAt: offline
          ? link.nextAt
          : later(outcome.ok || link.error !== null ? link.hours * HOUR : RETRY_MS),
        last: outcome.ok && outcome.value ? outcome.value : link.last,
        error: outcome.ok || offline ? null : outcome.error.messageKey,
        urls: outcome.ok ? [] : link.urls,
      });
      const d = outcome.ok ? outcome.value : null;
      if (d && d.added + d.removed + d.moved > 0) tell(s.name, d, link.follow);
      else if (manual && outcome.ok)
        deps.notify({
          level: 'info',
          messageKey: 'notice.linked.unchanged',
          params: { name: s.name },
        });
      if (!outcome.ok && manual)
        deps.notify({ level: 'error', messageKey: outcome.error.messageKey });
      if (!outcome.ok && !offline) log.warn('a linked playlist’s check failed', outcome.error.code);
    }
    deps.changed();
    await queueFor(id, [...new Set([...waiting, ...urls])]);
    return outcome;
  }

  /** Checks wait their turn: one at a time. */
  function check(id: number, manual = false): Promise<Result<LinkDiff | null>> {
    running++;
    const next = lane
      .then(() => checkNow(id, manual))
      .finally(() => {
        running--;
      });
    lane = next.catch(() => undefined);
    return next;
  }

  /** The schedule: matched additions to download, then the most overdue check, if any. */
  async function tick(): Promise<void> {
    if (stopped || running > 0 || deps.isOffline()) return;
    try {
      await flushPending();
      const due = (st.linked.all() as { id: number; link: string | null }[])
        .map((r) => ({ id: r.id, link: linkOf(r.link) }))
        .filter((r) => r.link?.on && (r.link.nextAt ?? 0) <= now())
        .sort((a, b) => (a.link?.nextAt ?? 0) - (b.link?.nextAt ?? 0));
      const first = due[0];
      if (first) await check(first.id);
    } catch (e) {
      log.error('the linked playlists’ schedule failed', e);
    }
  }

  function info(id: number): LinkInfo | null {
    const s = stored(id);
    if (!s || s.source === null || s.kind === 'smart') return null;
    const site = linkSite(s.source);
    if (site === null) return null;
    const l = s.link ?? LinkSchema.parse({ source: s.source });
    return {
      site,
      on: l.on,
      follow: l.follow || uploadsOf(s.source) !== null,
      hours: l.hours,
      auto: l.auto,
      minS: l.minS,
      maxS: l.maxS,
      checkedAt: l.checkedAt,
      nextAt: l.nextAt,
      checking: checking.has(id),
      last: l.last,
      error: l.error,
    };
  }

  const unknownPlaylist = (): Result<never> => fail('PLAYLIST_UNKNOWN', 'error.playlist.unknown');
  /** A failure the user should see: commands from the UI drop their results. */
  const told = (r: Result<unknown>): void => {
    if (!r.ok) deps.notify({ level: 'error', messageKey: r.error.messageKey });
  };

  onMainCommand('playlist.link', ({ id }) => {
    const s = stored(id);
    if (!s) return unknownPlaylist();
    const site = s.source === null || s.kind === 'smart' ? null : linkSite(s.source);
    if (site === null || s.source === null) {
      const r = fail('LINK_UNLINKABLE', 'error.linked.unlinkable');
      told(r);
      return r;
    }
    if (s.link?.on) return ok({});
    // A channel's page is followed: its uploads from now on (ADR-214).
    const uploads = uploadsOf(s.source);
    save(id, {
      ...LinkSchema.parse({ ...(s.link ?? {}), source: uploads ?? s.source }),
      on: true,
      follow: uploads !== null,
      keys: null,
      pending: [],
      last: null,
      error: null,
      nextAt: now(),
    });
    deps.changed();
    // The first look: a yt-dlp list's entries as they are now; a Spotify list's changes since
    // it was imported.
    void check(id);
    return ok({});
  });
  onMainCommand('playlist.unlink', ({ id }) => {
    const s = stored(id);
    if (!s) return unknownPlaylist();
    if (!s.link?.on) return ok({});
    save(id, { ...s.link, on: false, keys: null, pending: [], nextAt: null, error: null });
    deps.changed();
    deps.notify({ level: 'info', messageKey: 'notice.linked.unlinked', params: { name: s.name } });
    return ok({});
  });
  onMainCommand('playlist.checkLink', async ({ id }) => {
    const r = await check(id, true);
    return r.ok ? ok({}) : r;
  });
  onMainCommand('playlist.linkOptions', ({ id, ...o }) => {
    const s = stored(id);
    if (!s?.link?.on) {
      const r = fail('LINK_NOT_LINKED', 'error.linked.notLinked');
      told(r);
      return r;
    }
    const link: Link = {
      ...s.link,
      ...(o.hours === undefined ? {} : { hours: o.hours }),
      ...(o.auto === undefined ? {} : { auto: o.auto }),
      ...(o.minS === undefined ? {} : { minS: o.minS }),
      ...(o.maxS === undefined ? {} : { maxS: o.maxS }),
    };
    // Lengths that leave nothing out of every upload can't be chosen.
    if (link.minS !== null && link.maxS !== null && link.minS > link.maxS) {
      const r = fail('LINK_LENGTHS', 'error.linked.lengths');
      told(r);
      return r;
    }
    // A new interval counts from the last check.
    if (o.hours !== undefined)
      link.nextAt = Math.round((link.checkedAt ?? now()) + o.hours * HOUR * (0.9 + 0.2 * random()));
    save(id, link);
    deps.changed();
    return ok({});
  });
  onMainCommand('import.follow', async ({ url }) => {
    const uploads = uploadsOf(url);
    const r: Result<Record<string, never>> = await (async () => {
      if (uploads === null) return fail('LINK_NOT_CHANNEL', 'error.linked.notChannel');
      // Followed already: its playlist opens.
      const had = st.following.get(uploads) as number | undefined;
      if (had !== undefined) {
        deps.open(`playlist/${String(had)}`);
        return ok({});
      }
      if (deps.isOffline()) return fail('NET_OFFLINE', 'error.net.offline');
      const listed = await deps.listEntries(uploads, FOLLOW_DEPTH);
      if (!listed.ok) return listed;
      const name = listed.value.uploader ?? listed.value.title;
      const id = deps.createPlaylist(name, uploads);
      // What the channel has now is seen: only later uploads join (ADR-214).
      save(id, {
        ...LinkSchema.parse({ source: uploads }),
        on: true,
        follow: true,
        keys: listed.value.entries.map(entryKey),
        checkedAt: now(),
        nextAt: later(24 * HOUR),
      });
      deps.changed();
      deps.open(`playlist/${String(id)}`);
      deps.notify({ level: 'info', messageKey: 'notice.linked.following', params: { name } });
      return ok({});
    })();
    told(r);
    return r;
  });

  /** The source of `trackId`, or of the song playing; null when it has none. */
  function sourceUrl(trackId: number | undefined): string | null {
    const id = trackId ?? deps.current();
    if (id === null) return null;
    return provenance(id).find((p) => p.url !== null)?.url ?? null;
  }
  onMainCommand('track.openSource', ({ trackId }) => {
    const url = sourceUrl(trackId);
    if (url === null || !deps.openExternal(url)) {
      const r = fail('TRACK_NO_SOURCE', 'error.linked.noSource');
      told(r);
      return r;
    }
    return ok({});
  });

  function provenance(trackId: number): Provenance[] {
    return st.provenance.all(trackId) as Provenance[];
  }

  return {
    info,
    provenance,
    query: (trackId) => ((st.query.get(trackId) as string | undefined) ?? '').slice(0, 200),
    check: (id) => check(id, true),
    start() {
      timer ??= setInterval(() => void tick(), deps.tickMs ?? TICK_MS);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      timer = null;
    },
  };
}
