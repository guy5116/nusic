// Manual playlists (phase-1 §1.6, data-model.md §Playlists). Items have their own IDs, so a track
// can appear twice. Positions are fractional: an insert or move writes only the items it places,
// and the playlist is renumbered 1..n when neighbors get closer than MIN_GAP. Every edit to items
// first snapshots them and logs an undo entry, in the same transaction (ADR-076). A smart playlist
// (phase-4 §4.5) has rules and no items: its songs are what the rules match on each read, and
// item edits leave it alone (ADR-264). Reads that run rules (list, get, exportRows) are made on the
// database worker (db/reader.ts, ADR-465); main uses this repo for writes and cheap reads.
import type Database from 'better-sqlite3';
import {
  GhostSchema,
  type Ghost,
  type ItemTarget,
  type PlaylistDetail,
  type PlaylistRow,
} from '../../shared/library';
import type { SmartRules } from '../../shared/smart';
import { CREDITS } from './browse';
import { rulesOf, smartTracks } from './smart';
import {
  SnapItemsSchema,
  UndoLog,
  type DeletedPlaylist,
  type SnapItem,
  type UndoEntry,
} from './undo';

/** Neighbors closer than this are renumbered first (data-model.md §Playlists). */
export const MIN_GAP = 1e-6;

/**
 * `k` increasing positions strictly between `lo` and `hi` (null: no neighbor on that side), or
 * null when they would sit closer than MIN_GAP.
 */
export function positionsBetween(lo: number | null, hi: number | null, k: number): number[] | null {
  const at = (f: (i: number) => number): number[] => Array.from({ length: k }, (_, i) => f(i));
  if (lo === null) return hi === null ? at((i) => i + 1) : at((i) => hi - k + i);
  if (hi === null) return at((i) => lo + i + 1);
  const step = (hi - lo) / (k + 1);
  return step >= MIN_GAP ? at((i) => lo + step * (i + 1)) : null;
}

/** Where a playlist item's file is, for export; nulls for an item whose track is gone. */
export interface ExportRow {
  root: string | null;
  relPath: string | null;
  title: string | null;
  artist: string | null;
  /** JSPF only; M3U has no place for it. */
  album?: string | null;
  durationMs: number | null;
}

/** A ghost row's song from its `ghost_json`; null when there is none or it doesn't parse. */
function ghostOf(json: string | null): Ghost | null {
  if (json === null) return null;
  try {
    const g = GhostSchema.safeParse(JSON.parse(json));
    return g.success ? g.data : null;
  } catch {
    return null;
  }
}

/** Items as snapshots store them: [track, ghost, reason], in order. */
const ITEMS_JSON = `SELECT coalesce(json_group_array(json_array(track_id, ghost_json, ghost_reason)
  ORDER BY position, id), '[]') FROM playlist_items WHERE playlist_id = ?`;
/** Inserts snapshot items 1..n; a track deleted since comes back as a ghost (no track). */
const INSERT_ITEMS = `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason,
  position)
  SELECT @id, (SELECT t.id FROM tracks t WHERE t.id = j.value ->> 0), j.value ->> 1, j.value ->> 2,
    j.key + 1
  FROM json_each(@items) j`;

export class PlaylistRepo {
  readonly undoLog: UndoLog;
  private readonly cache = new Map<string, Database.Statement>();

  constructor(
    private readonly db: Database.Database,
    private readonly now: () => number = Date.now,
  ) {
    this.undoLog = new UndoLog(db, now);
  }

  private st(sql: string): Database.Statement {
    let s = this.cache.get(sql);
    if (!s) {
      s = this.db.prepare(sql);
      this.cache.set(sql, s);
    }
    return s;
  }

  list(): PlaylistRow[] {
    const rows = this.st(
      `SELECT p.id, p.name, p.kind, p.updated_at AS updatedAt,
         (SELECT count(*) FROM playlist_items i WHERE i.playlist_id = p.id) AS count
       FROM playlists p ORDER BY p.position, p.id`,
    ).all() as PlaylistRow[];
    const at = this.now();
    for (const p of rows)
      if (p.kind === 'smart') p.count = smartTracks(this.db, p.id, at)?.length ?? 0;
    return rows;
  }

  name(id: number): string | null {
    const r = this.st('SELECT name FROM playlists WHERE id = ?').pluck().get(id) as
      string | undefined;
    return r ?? null;
  }

  /** A track that is gone or missing (its file is not there) has track ID null (ADR-079). */
  get(id: number): PlaylistDetail | null {
    const name = this.name(id);
    if (name === null) return null;
    const rules = rulesOf(this.db, id);
    if (rules !== null) return this.smart(id, name, rules === 'invalid' ? null : rules);
    const items = this.st(
      `SELECT i.id, t.id AS trackId, CASE WHEN t.id IS NULL THEN i.ghost_json END AS ghost
       FROM playlist_items i
         LEFT JOIN tracks t ON t.id = i.track_id AND t.missing_since IS NULL
       WHERE i.playlist_id = ? ORDER BY i.position, i.id`,
    ).all(id) as { id: number; trackId: number | null; ghost: string | null }[];
    const durationMs = this.st(
      `SELECT coalesce(sum(t.duration_ms), 0) FROM playlist_items i
       JOIN tracks t ON t.id = i.track_id WHERE i.playlist_id = ? AND t.missing_since IS NULL`,
    )
      .pluck()
      .get(id) as number;
    // The first item with a cover: the track's own, else its album's (as the now-playing bar).
    const art = this.st(
      `SELECT coalesce(tc.hash, ac.hash) FROM playlist_items i
         JOIN tracks t ON t.id = i.track_id AND t.missing_since IS NULL
         LEFT JOIN albums al ON al.id = t.album_id
         LEFT JOIN covers tc ON tc.hash = t.cover_hash AND tc.state = 'ready'
         LEFT JOIN covers ac ON ac.hash = al.cover_hash AND ac.state = 'ready'
       WHERE i.playlist_id = ? AND coalesce(tc.hash, ac.hash) IS NOT NULL
       ORDER BY i.position, i.id LIMIT 1`,
    )
      .pluck()
      .get(id) as string | undefined;
    return {
      id,
      name,
      kind: this.kind(id) ?? 'manual',
      count: items.length,
      durationMs,
      art: art ?? null,
      itemIds: items.map((i) => i.id),
      trackIds: items.map((i) => i.trackId),
      ghosts: items.map((i) => ghostOf(i.ghost)),
      rules: null,
    };
  }

  /** A smart playlist as the page shows it: the tracks its rules match now, keyed by track. */
  private smart(id: number, name: string, rules: SmartRules | null): PlaylistDetail {
    const ids = rules === null ? [] : (smartTracks(this.db, id, this.now()) ?? []);
    const json = JSON.stringify(ids);
    const durationMs = this.st(
      `SELECT coalesce(sum(duration_ms), 0) FROM tracks
       WHERE id IN (SELECT value FROM json_each(?))`,
    )
      .pluck()
      .get(json) as number;
    // The first song with a cover, in the playlist's order.
    const art = this.st(
      `SELECT coalesce(tc.hash, ac.hash) FROM json_each(?) j
         JOIN tracks t ON t.id = j.value
         LEFT JOIN albums al ON al.id = t.album_id
         LEFT JOIN covers tc ON tc.hash = t.cover_hash AND tc.state = 'ready'
         LEFT JOIN covers ac ON ac.hash = al.cover_hash AND ac.state = 'ready'
       WHERE coalesce(tc.hash, ac.hash) IS NOT NULL ORDER BY j.key LIMIT 1`,
    )
      .pluck()
      .get(json) as string | undefined;
    return {
      id,
      name,
      kind: 'smart',
      count: ids.length,
      durationMs,
      art: art ?? null,
      itemIds: ids,
      trackIds: ids,
      ghosts: ids.map(() => null),
      rules,
    };
  }

  kind(id: number): PlaylistDetail['kind'] | null {
    const k = this.st('SELECT kind FROM playlists WHERE id = ?').pluck().get(id) as
      PlaylistDetail['kind'] | undefined;
    return k ?? null;
  }

  /** A new smart playlist at the end of the sidebar. */
  createSmart(name: string, rules: SmartRules): number {
    const at = this.now();
    return Number(
      this.st(
        `INSERT INTO playlists (name, kind, rules_json, created_at, updated_at, position)
         VALUES (?, 'smart', ?, ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM playlists))`,
      ).run(name, JSON.stringify(rules), at, at).lastInsertRowid,
    );
  }

  /** New name and rules for a smart playlist; false when `id` is not one. */
  updateSmart(id: number, name: string, rules: SmartRules): boolean {
    return (
      this.st(
        `UPDATE playlists SET name = ?, rules_json = ?, updated_at = ?
         WHERE id = ? AND kind = 'smart'`,
      ).run(name, JSON.stringify(rules), this.now(), id).changes > 0
    );
  }

  /** A new playlist at the end of the sidebar, holding `trackIds` in order. */
  create(name: string, trackIds: readonly number[] = []): number {
    return this.db.transaction(() => {
      const at = this.now();
      const id = Number(
        this.st(
          `INSERT INTO playlists (name, kind, created_at, updated_at, position)
           VALUES (?, 'manual', ?, ?, (SELECT coalesce(max(position), 0) + 1 FROM playlists))`,
        ).run(name, at, at).lastInsertRowid,
      );
      this.insertTracks(id, trackIds, positionsBetween(null, null, trackIds.length) ?? []);
      return id;
    })();
  }

  rename(id: number, name: string): boolean {
    return (
      this.st('UPDATE playlists SET name = ?, updated_at = ? WHERE id = ?').run(
        name,
        this.now(),
        id,
      ).changes > 0
    );
  }

  /** A copy named `name`, placed right after the original; a smart one keeps its rules. */
  duplicate(id: number, name: string): number | null {
    return this.db.transaction(() => {
      if (this.name(id) === null) return null;
      const copy = this.create(name);
      this.st(
        `UPDATE playlists SET kind = o.kind, rules_json = o.rules_json
         FROM (SELECT kind, rules_json FROM playlists WHERE id = ?) o
         WHERE playlists.id = ? AND o.kind = 'smart'`,
      ).run(id, copy);
      this.st(
        `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason, position)
         SELECT ?, track_id, ghost_json, ghost_reason, position FROM playlist_items
         WHERE playlist_id = ? ORDER BY position, id`,
      ).run(copy, id);
      this.reorder(copy, { id, position: 'after' });
      return copy;
    })();
  }

  /** Deletes the playlist (its items and snapshots go with it); undo puts it back. */
  delete(id: number): boolean {
    return this.db.transaction(() => {
      const p = this.st(
        `SELECT id, name, kind, rules_json AS rulesJson, link_json AS linkJson,
           created_at AS createdAt, position FROM playlists WHERE id = ?`,
      ).get(id) as Omit<DeletedPlaylist, 'items'> | undefined;
      if (!p) return false;
      const payload: DeletedPlaylist = { ...p, items: this.items(id) };
      this.st('DELETE FROM playlists WHERE id = ?').run(id);
      this.undoLog.push({ kind: 'playlist_delete', payload });
      return true;
    })();
  }

  /** Appends tracks, or inserts them before or after an item; the number added. */
  add(id: number, trackIds: readonly number[], at?: ItemTarget): number {
    let added = 0;
    this.edit(id, 'add', () => {
      const place = (): number[] | null => {
        if (!at) return positionsBetween(this.maxPosition(id), null, trackIds.length);
        const pos = this.position(id, at.itemId);
        if (pos === null) return null;
        return at.position === 'before'
          ? positionsBetween(this.neighbor(id, pos, 'before', []), pos, trackIds.length)
          : positionsBetween(pos, this.neighbor(id, pos, 'after', []), trackIds.length);
      };
      if (at && this.position(id, at.itemId) === null) return false;
      const positions = place() ?? (this.rebalance(id), place());
      added = positions === null ? 0 : this.insertTracks(id, trackIds, positions);
      return added > 0;
    });
    return added;
  }

  remove(id: number, itemIds: readonly number[]): number {
    let removed = 0;
    this.edit(id, 'remove', () => {
      removed = this.st(
        `DELETE FROM playlist_items WHERE playlist_id = ?
         AND id IN (SELECT value FROM json_each(?))`,
      ).run(id, JSON.stringify(itemIds)).changes;
      return removed > 0;
    });
    return removed;
  }

  /** Moves items (keeping their order) next to `target`, which is not one of them. */
  move(id: number, itemIds: readonly number[], target: ItemTarget): boolean {
    return this.edit(id, 'move', () => {
      const moving = this.st(
        `SELECT id FROM playlist_items WHERE playlist_id = ?
         AND id IN (SELECT value FROM json_each(?)) ORDER BY position, id`,
      )
        .pluck()
        .all(id, JSON.stringify(itemIds)) as number[];
      if (moving.length === 0 || moving.includes(target.itemId)) return false;
      const place = (): number[] | null => {
        const pos = this.position(id, target.itemId);
        if (pos === null) return null;
        const other = this.neighbor(id, pos, target.position, moving);
        return target.position === 'before'
          ? positionsBetween(other, pos, moving.length)
          : positionsBetween(pos, other, moving.length);
      };
      if (this.position(id, target.itemId) === null) return false;
      const positions = place() ?? (this.rebalance(id), place());
      if (!positions) return false;
      const set = this.st('UPDATE playlist_items SET position = ? WHERE id = ?');
      moving.forEach((item, i) => set.run(positions[i], item));
      return true;
    });
  }

  /**
   * A linked playlist's re-check (phase-3 §3.6): `fn` changes its items, snapshotted first and
   * undoable like any edit; false when it changed nothing.
   */
  sync(id: number, fn: () => boolean): boolean {
    return this.edit(id, 'sync', fn);
  }

  /** The playlist's place in the sidebar: the list is renumbered 1..n (it is short). */
  reorder(id: number, target: { id: number; position: 'before' | 'after' }): boolean {
    if (id === target.id) return false;
    return this.db.transaction(() => {
      const order = this.st('SELECT id FROM playlists ORDER BY position, id')
        .pluck()
        .all() as number[];
      if (!order.includes(id) || !order.includes(target.id)) return false;
      const rest = order.filter((x) => x !== id);
      rest.splice(rest.indexOf(target.id) + (target.position === 'after' ? 1 : 0), 0, id);
      const set = this.st('UPDATE playlists SET position = ? WHERE id = ?');
      rest.forEach((p, i) => set.run(i + 1, p));
      return true;
    })();
  }

  /** Applies an undo entry; the playlist it changed, or null when that is gone. */
  undo(e: UndoEntry): number | null {
    return this.db.transaction(() => {
      if (e.kind === 'playlist_delete') {
        const { items, ...p } = e.payload;
        // The same ID when it is still free, so links to it work again.
        const id = Number(
          this.st(
            `INSERT INTO playlists (id, name, kind, rules_json, link_json, created_at, updated_at,
               position)
             VALUES ((SELECT CASE WHEN EXISTS (SELECT 1 FROM playlists WHERE id = @id)
               THEN NULL ELSE @id END), @name, @kind, @rulesJson, @linkJson, @createdAt, @now,
               @position)`,
          ).run({ ...p, now: this.now() }).lastInsertRowid,
        );
        this.st(INSERT_ITEMS).run({ id, items: JSON.stringify(items) });
        return id;
      }
      if (e.kind !== 'playlist_edit') return null; // not a playlist's
      const snap = this.st(
        'SELECT playlist_id AS id, items_json AS json FROM playlist_snapshots WHERE id = ?',
      ).get(e.payload.snapshotId) as { id: number; json: string } | undefined;
      this.st('DELETE FROM playlist_snapshots WHERE id = ?').run(e.payload.snapshotId);
      if (!snap) return null; // its playlist was deleted since
      const items = SnapItemsSchema.safeParse(JSON.parse(snap.json));
      if (!items.success) return null;
      this.st('DELETE FROM playlist_items WHERE playlist_id = ?').run(snap.id);
      this.st(INSERT_ITEMS).run({ id: snap.id, items: JSON.stringify(items.data) });
      this.st('UPDATE playlists SET updated_at = ? WHERE id = ?').run(this.now(), snap.id);
      return snap.id;
    })();
  }

  /** Every item in order with where its file is (export); a smart playlist's songs as of now. */
  exportRows(id: number): ExportRow[] {
    const smart = smartTracks(this.db, id, this.now());
    if (smart !== null)
      return this.st(
        `SELECT r.path AS root, t.rel_path AS relPath, t.title, ${CREDITS} AS artist,
           (SELECT title FROM albums WHERE id = t.album_id) AS album, t.duration_ms AS durationMs
         FROM json_each(?) j JOIN tracks t ON t.id = j.value
           JOIN library_roots r ON r.id = t.root_id
         ORDER BY j.key`,
      ).all(JSON.stringify(smart)) as ExportRow[];
    return this.st(
      `SELECT r.path AS root, t.rel_path AS relPath, t.title, ${CREDITS} AS artist,
         (SELECT title FROM albums WHERE id = t.album_id) AS album, t.duration_ms AS durationMs
       FROM playlist_items i
         LEFT JOIN tracks t ON t.id = i.track_id
         LEFT JOIN library_roots r ON r.id = t.root_id
       WHERE i.playlist_id = ? ORDER BY i.position, i.id`,
    ).all(id) as ExportRow[];
  }

  /**
   * Snapshot, change, log the undo entry, all in one transaction. A change that does nothing
   * (`fn` returns false) is rolled back, so it leaves no snapshot and no undo entry.
   * ponytail: snapshots copy the whole playlist, about 17 bytes and 0.5 ms per 1,000 items; a
   * 20,000-song playlist edited 500 times keeps ~175 MB. Log only the changed rows (added IDs,
   * removed rows, old positions) if playlists that large become usual (ADR-076).
   */
  private edit(id: number, reason: string, fn: () => boolean): boolean {
    const nothing = new Error('nothing changed');
    try {
      this.db.transaction(() => {
        // A smart playlist's songs come from its rules, never from edits (ADR-264).
        const kind = this.kind(id);
        if (kind === null || kind === 'smart') throw nothing;
        const at = this.now();
        const snapshotId = Number(
          this.st(
            `INSERT INTO playlist_snapshots (playlist_id, items_json, reason, at)
             VALUES (@id, (${ITEMS_JSON.replace('?', '@id')}), @reason, @at)`,
          ).run({ id, reason, at }).lastInsertRowid,
        );
        if (!fn()) throw nothing;
        this.st('UPDATE playlists SET updated_at = ? WHERE id = ?').run(at, id);
        this.undoLog.push({ kind: 'playlist_edit', payload: { snapshotId } });
      })();
      return true;
    } catch (e) {
      if (e === nothing) return false;
      throw e;
    }
  }

  private items(id: number): SnapItem[] {
    return SnapItemsSchema.parse(JSON.parse(this.st(ITEMS_JSON).pluck().get(id) as string));
  }

  /** Inserts the tracks the library knows at these positions; the number inserted. */
  private insertTracks(id: number, trackIds: readonly number[], positions: number[]): number {
    const ins = this.st(
      `INSERT INTO playlist_items (playlist_id, track_id, position)
       SELECT ?, id, ? FROM tracks WHERE id = ?`,
    );
    return trackIds.reduce((n, t, i) => n + ins.run(id, positions[i], t).changes, 0);
  }

  private maxPosition(id: number): number | null {
    return this.st('SELECT max(position) FROM playlist_items WHERE playlist_id = ?')
      .pluck()
      .get(id) as number | null;
  }

  private position(id: number, itemId: number): number | null {
    const p = this.st('SELECT position FROM playlist_items WHERE id = ? AND playlist_id = ?')
      .pluck()
      .get(itemId, id) as number | undefined;
    return p ?? null;
  }

  /** The nearest position before or after `pos`, not counting `skip`. */
  private neighbor(
    id: number,
    pos: number,
    side: 'before' | 'after',
    skip: readonly number[],
  ): number | null {
    const sql =
      side === 'before'
        ? `SELECT max(position) FROM playlist_items WHERE playlist_id = ? AND position < ?
           AND id NOT IN (SELECT value FROM json_each(?))`
        : `SELECT min(position) FROM playlist_items WHERE playlist_id = ? AND position > ?
           AND id NOT IN (SELECT value FROM json_each(?))`;
    return this.st(sql).pluck().get(id, pos, JSON.stringify(skip)) as number | null;
  }

  /** Renumbers the playlist 1..n in its current order (data-model.md §Playlists). */
  private rebalance(id: number): void {
    this.st(
      `UPDATE playlist_items SET position = r.n FROM (
         SELECT id, row_number() OVER (ORDER BY position, id) AS n FROM playlist_items
         WHERE playlist_id = ?) r
       WHERE playlist_items.id = r.id`,
    ).run(id);
  }
}
