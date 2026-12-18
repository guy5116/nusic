// The undo log (data-model.md §Undo): newest entry first, kept 30 days or 500 entries, whichever
// comes first, across restarts. Payloads are zod-validated JSON. Milestone 1.6 writes the
// playlist kinds, 4.6 tag edits and file moves, 3.3 review decisions, 4.8 (the Doctor) library
// removals, trashed files, ignored findings and seek headers, 3.7 imported listening history.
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

/** Tables whose rows go with a track (ON DELETE CASCADE). Waveforms are measured again. */
export const OWNED_TABLES = [
  'track_artists',
  'track_sources',
  'track_lyrics',
  'album_overrides',
] as const;
/** Tables whose rows stay and lose their link to a removed track (ON DELETE SET NULL). */
export const LINK_TABLES = ['playlist_items', 'plays', 'import_items'] as const;
/** A row as SQLite gives it: column → value. Columns are checked against the table on restore. */
const RowSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),
  z.union([z.string(), z.number(), z.null()]),
);
export type Row = z.output<typeof RowSchema>;

/**
 * Songs removed from the library, whole (data-model.md §Undo `library_remove`): their rows, the
 * rows that went with them, their albums and artists in case those were pruned, and every link
 * that was cut, as `[table, row, track, the duplicate kept instead or null]`.
 */
export const RemovedSchema = z.object({
  tracks: z.array(RowSchema).max(EDIT_MAX),
  owned: z.array(z.tuple([z.enum(OWNED_TABLES), RowSchema])),
  albums: z.array(RowSchema),
  artists: z.array(RowSchema),
  links: z.array(
    z.tuple([
      z.enum(LINK_TABLES),
      z.number().int().positive(),
      z.number().int().positive(),
      z.number().int().positive().nullable(),
    ]),
  ),
});
export type Removed = z.output<typeof RemovedSchema>;

/** Seek headers the Doctor wrote (ADR-293): each file, and the SHA-256 of the frame it put in. */
export const RemuxUndoSchema = z.object({
  files: z
    .array(
      z.object({
        trackId: z.number().int().positive(),
        sha: z.string().regex(/^[0-9a-f]{64}$/),
      }),
    )
    .max(EDIT_MAX),
});
export type RemuxUndo = z.output<typeof RemuxUndoSchema>;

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
  /** Songs whose files were gone, removed from the library (the Doctor, 4.8). */
  z.object({ kind: z.literal('library_remove'), payload: RemovedSchema }),
  /**
   * Files moved to the OS trash, with their songs: these come back; the files stay there. Where
   * each file was is in its track row (root and relative path).
   */
  z.object({ kind: z.literal('trash'), payload: RemovedSchema }),
  /** Doctor findings set aside (ADR-296): `[check, key]`. */
  z.object({
    kind: z.literal('doctor_ignore'),
    payload: z.object({ keys: z.array(z.tuple([z.string().max(50), z.string().max(300)])) }),
  }),
  z.object({ kind: z.literal('remux'), payload: RemuxUndoSchema }),
  /** Listening history imported (3.7, ADR-455): undo removes the import's plays. */
  z.object({
    kind: z.literal('history_import'),
    payload: z.object({ id: z.number().int().positive() }),
  }),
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
      amend: p('UPDATE undo_log SET payload_json = ? WHERE id = ? AND kind = ?'),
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

  /** Replaces a live entry's payload: a batch's entry growing as each file is done (ADR-293). */
  amend(id: number, e: UndoEntry): void {
    this.s.amend.run(JSON.stringify(e.payload), id, e.kind);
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
