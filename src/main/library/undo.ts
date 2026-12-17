// The undo log (data-model.md §Undo): newest entry first, kept 30 days or 500 entries, whichever
// comes first, across restarts. Payloads are zod-validated JSON. Milestone 1.6 writes the
// playlist kinds, 4.6 tag edits and file moves, 3.3 review decisions; library removals join with
// their milestone.
// `edit.undo` takes the newest entry and hands it to its kind's handler (registerUndo).
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import { FILE_ITEMS_MAX } from '../../shared/playlist-import';
import { EDIT_MAX } from '../../shared/tag-edit';
import { onMainCommand } from '../commands/dispatcher';

export const UNDO_TTL_MS = 30 * 24 * 60 * 60 * 1000;
export const UNDO_MAX = 500;

/** One playlist item as snapshots and undo payloads store it. */
export const SnapItemSchema = z.tuple([
  z.number().int().positive().nullable(), // track_id
  z.string().nullable(), // ghost_json
  z.enum(['unmatched', 'removed', 'excluded']).nullable(), // ghost_reason
]);
export const SnapItemsSchema = z.array(SnapItemSchema);
export type SnapItem = z.output<typeof SnapItemSchema>;

/** A deleted playlist, whole, so undo can put it back (ADR-076). */
export const DeletedPlaylistSchema = z.object({
  id: z.number().int().positive(),
  name: z.string(),
  kind: z.enum(['manual', 'smart', 'linked']),
  rulesJson: z.string().nullable(),
  linkJson: z.string().nullable(),
  createdAt: z.number().int(),
  position: z.number(),
  items: SnapItemsSchema,
});
export type DeletedPlaylist = z.output<typeof DeletedPlaylistSchema>;

/**
 * Tag edits and renames (ADR-270): the tracks, and the snapshot file in `userData/undo/` that
 * holds what each file had before. It lives as long as its entry.
 */
export const FilesUndoSchema = z.object({
  snapshot: z.string().regex(/^[0-9a-f-]{36}\.jsonl$/),
  trackIds: z.array(z.number().int().positive()).max(EDIT_MAX),
});
export type FilesUndo = z.output<typeof FilesUndoSchema>;

/**
 * Review-queue decisions (ADR-174): each item as `[id, status before, candidate chosen, channel
 * credited, channel debited]`, and the status they were given. Undo puts back the ones still as
 * the decision left them.
 */
export const ReviewUndoSchema = z.object({
  to: z.enum(['auto', 'skipped']),
  items: z
    .array(
      z.tuple([
        z.number().int().positive(),
        z.enum(['review', 'not_found']),
        z.number().int().positive().nullable(),
        z.string().max(100).nullable(),
        z.string().max(100).nullable(),
      ]),
    )
    .max(FILE_ITEMS_MAX),
});
export type ReviewUndo = z.output<typeof ReviewUndoSchema>;

export const UndoEntrySchema = z.discriminatedUnion('kind', [
  /** Items of a playlist before an edit: restoring the snapshot reverts it. */
  z.object({
    kind: z.literal('playlist_edit'),
    payload: z.object({ snapshotId: z.number().int().positive() }),
  }),
  z.object({ kind: z.literal('playlist_delete'), payload: DeletedPlaylistSchema }),
  /** Tags written, and maybe files renamed with them. */
  z.object({ kind: z.literal('tag_edit'), payload: FilesUndoSchema }),
  /** Files renamed only (filename from tags). */
  z.object({ kind: z.literal('file_move'), payload: FilesUndoSchema }),
  /** Songs accepted or skipped in the review queue. */
  z.object({ kind: z.literal('review'), payload: ReviewUndoSchema }),
]);
export type UndoEntry = z.output<typeof UndoEntrySchema>;

export class UndoLog {
  private readonly s;

  constructor(
    db: Database.Database,
    private readonly now: () => number,
  ) {
    const p = (sql: string): Database.Statement => db.prepare(sql);
    this.s = {
      insert: p(`INSERT INTO undo_log (kind, payload_json, created_at, expires_at)
        VALUES (?, ?, ?, ?)`),
      prune: p(`DELETE FROM undo_log WHERE expires_at <= ?
        OR id NOT IN (SELECT id FROM undo_log ORDER BY id DESC LIMIT ${String(UNDO_MAX)})`),
      // Snapshots live as long as an entry points at them.
      orphans: p(`DELETE FROM playlist_snapshots WHERE id NOT IN (
        SELECT payload_json ->> '$.snapshotId' FROM undo_log WHERE kind = 'playlist_edit')`),
      newest: p(`SELECT id, kind, payload_json AS json FROM undo_log WHERE expires_at > ?
        ORDER BY id DESC LIMIT 1`),
      drop: p('DELETE FROM undo_log WHERE id = ?'),
      snapshots: p(`SELECT payload_json ->> '$.snapshot' FROM undo_log
        WHERE kind IN ('tag_edit', 'file_move')`),
    };
  }

  /** Call inside the transaction that makes the change. */
  push(e: UndoEntry): void {
    const at = this.now();
    this.s.insert.run(e.kind, JSON.stringify(e.payload), at, at + UNDO_TTL_MS);
    this.s.prune.run(at);
    this.s.orphans.run();
  }

  /** Snapshot files that live entries point at (ADR-270). */
  snapshots(): Set<string> {
    return new Set(this.s.snapshots.pluck().all() as string[]);
  }

  /** The newest live entry's ID: what a notice's Undo button undoes. */
  newest(): number | null {
    const row = this.s.newest.get(this.now()) as { id: number } | undefined;
    return row?.id ?? null;
  }

  /**
   * Takes the newest live entry off the log; `invalid` when its payload doesn't parse. With
   * `only`, takes it only if it is that entry (`stale`: something newer came after it).
   */
  pop(only?: number): UndoEntry | 'invalid' | 'stale' | null {
    const row = this.s.newest.get(this.now()) as
      { id: number; kind: string; json: string } | undefined;
    if (!row) return null;
    if (only !== undefined && row.id !== only) return 'stale';
    this.s.drop.run(row.id);
    let payload: unknown;
    try {
      payload = JSON.parse(row.json);
    } catch {
      return 'invalid';
    }
    const parsed = UndoEntrySchema.safeParse({ kind: row.kind, payload });
    return parsed.success ? parsed.data : 'invalid';
  }
}

type Handlers = {
  [K in UndoEntry['kind']]: (e: Extract<UndoEntry, { kind: K }>) => void | Promise<void>;
};

/**
 * `edit.undo`: takes the newest live entry (or `entry`, if it is still the newest) and has its
 * kind's handler revert it (data-model.md §Undo).
 */
export function registerUndo(
  log: UndoLog,
  notify: (n: EventPayload<'app.notice'>) => void,
  handlers: Handlers,
): void {
  onMainCommand('edit.undo', async ({ entry }) => {
    const e = log.pop(entry);
    if (e === null || e === 'stale') {
      notify({
        level: 'info',
        messageKey: e === null ? 'notice.undo.nothing' : 'notice.undo.stale',
      });
      return;
    }
    if (e === 'invalid') {
      notify({ level: 'warning', messageKey: 'notice.undo.invalid' });
      return;
    }
    await (handlers[e.kind] as (x: UndoEntry) => void | Promise<void>)(e);
  });
}
