// The tag editor in main (phase-4 §4.6): loads what the editor shows, writes what its preview
// showed, and undoes it. Every write goes through TagWriter (ADR-009), and its snapshot of the
// previous tags and pictures goes into the undo log (data-model.md §Undo, ADR-270). Files in a
// folder the user watches are their own: changing them asks first in a native dialog that names
// the files (security.md §8, ADR-272). A rename files the track the way downloads are filed
// (naming.md), and is undone too. The library rescans each file it changed.
import { randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import { sanitizeComponent, tagText } from '../../shared/sanitize';
import type { SettingId, SettingValue } from '../../shared/settings';
import {
  type AcoustidState,
  changes,
  EDIT_FIELDS,
  EDIT_MAX,
  LOOKUP_MAX,
  type EditTrack,
  type TagChanges,
  type TagEdit,
  type TagValues,
} from '../../shared/tag-edit';
import { onMainCommand } from '../commands/dispatcher';
import { fileInto } from '../downloads/filing';
import type { Enriched } from '../downloads/musicbrainz';
import type { Roots } from '../library/roots';
import type { FilesUndo, UndoLog } from '../library/undo';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import { taggable, type Picture, type Props, type TagSnapshot, type TagWriter } from './tag-writer';

const log = logger('tags');

/** Files a watched-folder confirmation names before "and N more". */
const LISTED = 10;
const WRITE_TIMEOUT_MS = 60_000;

const b64 = z.string().transform((s): Uint8Array => new Uint8Array(Buffer.from(s, 'base64')));
const SnapshotFileSchema = z.object({
  version: z.literal(1),
  files: z.array(
    z.object({
      trackId: z.number().int().positive(),
      rootId: z.number().int().positive(),
      /** Where the edit left the file, and where it was before a rename (null: not renamed). */
      rel: z.string(),
      from: z.string().nullable(),
      before: z
        .object({
          props: z.record(z.string(), z.array(z.string())),
          pictures: z
            .array(
              z.object({ data: b64, mime: z.string(), type: z.string(), description: z.string() }),
            )
            .nullable(),
          id3v1: b64.nullable(),
        })
        .nullable(),
    }),
  ),
});
type SnapshotFile = z.output<typeof SnapshotFileSchema>;
type FileUndo = SnapshotFile['files'][number];

const encode = (f: SnapshotFile): string =>
  JSON.stringify(f, (_k, v: unknown) =>
    v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v,
  );

/** The changed fields as TagLib properties; an empty value removes the field. */
export function toProps(set: TagChanges): Props {
  const text = (s: string): string[] => (tagText(s) ? [tagText(s)] : []);
  const list = (xs: readonly string[]): string[] => xs.map((x) => tagText(x)).filter(Boolean);
  const num = (n: number | null): string[] => (n === null ? [] : [String(n)]);
  const keys: { [F in keyof TagValues]: [string, (v: TagValues[F]) => string[]] } = {
    title: ['TITLE', text],
    artists: ['ARTIST', list],
    album: ['ALBUM', text],
    albumArtists: ['ALBUMARTIST', list],
    track: ['TRACKNUMBER', num],
    trackTotal: ['TRACKTOTAL', num],
    disc: ['DISCNUMBER', num],
    discTotal: ['DISCTOTAL', num],
    year: ['DATE', num],
    genres: ['GENRE', list],
  };
  const out: Props = {};
  for (const f of EDIT_FIELDS) {
    const v = set[f];
    if (v === undefined) continue;
    const [key, conv] = keys[f] as [string, (x: unknown) => string[]];
    out[key] = conv(v);
  }
  return out;
}

export interface EditorDeps {
  sqlite: Database.Database;
  writer: TagWriter;
  roots: Pick<Roots, 'get'>;
  undoLog: UndoLog;
  /** userData/undo: the snapshot files. */
  undoDir: string;
  settings: { get<Id extends SettingId>(id: Id): SettingValue<Id> };
  /** A native yes/no (security.md §7); true for yes. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Rescans a root; files marked changed are read again. */
  rescan: (rootId: number) => Promise<unknown>;
  /** Auto-tag: MusicBrainz's tags for a track (phase-2 §2.4's rule), or null. */
  enrich: (
    info: Enriched['info'],
    durationS: number | null,
    group: string | null,
  ) => Promise<Enriched | null>;
  acoustid: {
    status(): Promise<AcoustidState>;
    identify(
      target: { path: string; root: string },
      durationMs: number | null,
    ): Promise<{
      title: string;
      artists: string[];
    } | null>;
  };
}

export interface TagEditor {
  /** With `albums`, every track of their albums too ("apply to whole album"). */
  load(ids: readonly number[], albums: boolean): EditTrack[];
  /** Auto-tag proposals by track, never written: the editor shows them as a diff. */
  lookup(ids: readonly number[]): Promise<Result<{ trackId: number; set: TagChanges }[]>>;
  autoTagState(): Promise<AcoustidState>;
  apply(edits: readonly TagEdit[]): Promise<Result<object>>;
  undo(e: FilesUndo): Promise<void>;
  /** Deletes snapshot files no entry points at any more. */
  sweep(): Promise<void>;
}

interface Row {
  id: number;
  rootId: number;
  mode: EditTrack['mode'];
  rel: string;
  albumId: number | null;
  title: string | null;
  artists: string;
  album: string | null;
  albumArtist: string | null;
  track: number | null;
  trackTotal: number | null;
  disc: number | null;
  discTotal: number | null;
  year: number | null;
  genres: string;
  durationMs: number | null;
}

const strings = (json: string): string[] => {
  const v: unknown = JSON.parse(json);
  return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];
};

export function createTagEditor(deps: EditorDeps): TagEditor {
  const { sqlite } = deps;
  // The library's values: tags as the scanner read them (ADR-272).
  const select = sqlite.prepare(`
    SELECT t.id, t.root_id AS rootId, r.mode, t.rel_path AS rel, t.album_id AS albumId, t.title,
      (SELECT json_group_array(name) FROM (SELECT ar.name FROM track_artists ta
        JOIN artists ar ON ar.id = ta.artist_id
        WHERE ta.track_id = t.id AND ta.role != 'remixer' ORDER BY ta.position)) AS artists,
      a.title AS album, aa.name AS albumArtist, t.track_no AS track, t.track_total AS trackTotal,
      t.disc_no AS disc, a.disc_total AS discTotal, t.year, t.genres_json AS genres,
      t.duration_ms AS durationMs
    FROM tracks t JOIN library_roots r ON r.id = t.root_id AND r.removed_at IS NULL
      LEFT JOIN albums a ON a.id = t.album_id LEFT JOIN artists aa ON aa.id = a.album_artist_id
    WHERE t.id IN (SELECT value FROM json_each(?)) AND t.missing_since IS NULL
      AND t.scan_error IS NULL`);
  const albumMates = sqlite
    .prepare(
      `SELECT value FROM json_each(@ids) UNION
       SELECT id FROM tracks WHERE missing_since IS NULL AND album_id IN (
         SELECT album_id FROM tracks WHERE id IN (SELECT value FROM json_each(@ids)))
       LIMIT ${String(EDIT_MAX)}`,
    )
    .pluck();
  const rows = (ids: readonly number[]): Map<number, Row> =>
    new Map((select.all(JSON.stringify(ids)) as Row[]).map((r) => [r.id, r]));
  const valuesOf = (r: Row): TagValues => ({
    title: r.title ?? '',
    artists: strings(r.artists),
    album: r.album ?? '',
    albumArtists: r.albumArtist ? [r.albumArtist] : [],
    track: r.track,
    trackTotal: r.trackTotal,
    disc: r.disc,
    discTotal: r.discTotal,
    year: r.year,
    genres: strings(r.genres),
  });
  // A rename changes the row's path at once, and every file the editor changed is read again
  // by the next scan: an mtime no file has (ADR-273).
  const moved = sqlite.prepare('UPDATE tracks SET rel_path = ? WHERE id = ?');
  const stale = sqlite.prepare('UPDATE tracks SET mtime_ms = 0 WHERE id = ?');
  const where = sqlite.prepare(
    'SELECT root_id AS rootId, rel_path AS rel FROM tracks WHERE id = ?',
  );

  /** One apply or undo at a time: they write the same files. */
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = queue.then(fn);
    queue = run.catch(() => undefined);
    return run;
  };

  const abs = (root: string, rel: string): string => join(root, ...rel.split('/'));

  /** Writes a patch to a library file, keeping what the user's file already has (ADR-271). */
  const write = (
    root: string,
    rel: string,
    patch: { props: Props; pictures: Picture[] | null },
    id3v1: Uint8Array | null = null,
  ) =>
    deps.writer.write(abs(root, rel), patch, {
      within: root,
      id3v2Version: deps.settings.get('tags.id3v2Version'),
      preserve: true,
      id3v1,
      signal: new AbortController().signal,
      timeoutMs: WRITE_TIMEOUT_MS,
    });

  /**
   * Moves a library file to `to` the way filing does: folders made one at a time inside the
   * root, nothing replaced (a taken name gets " (2)"). Folders it leaves empty go.
   */
  async function move(root: string, from: string, to: string): Promise<Result<string>> {
    const src = abs(root, from);
    const realRoot = await realpath(root);
    const real = await realpath(src).catch(() => null);
    if (!real || !isInside(real, realRoot)) return err('SECURITY_PATH', 'error.tags.outside');
    const dirs = to.split('/');
    const name = dirs.pop() ?? '';
    const dot = name.lastIndexOf('.');
    const filed = await fileInto(root, dirs, name.slice(0, dot), name.slice(dot + 1), src);
    if (!filed.ok) return filed;
    for (let dir = dirname(real); isInside(dir, realRoot); dir = dirname(dir)) {
      if (
        !(await rmdir(dir).then(
          () => true,
          () => false,
        ))
      )
        break;
    }
    return ok(filed.value.rel);
  }

  /** A rename the editor may make: sanitized components, the same extension, inside the root. */
  const validRename = (from: string, to: string): boolean => {
    const ext = (p: string): string => p.slice(p.lastIndexOf('.')).toLowerCase();
    return (
      to.split('/').every((c) => sanitizeComponent(c) === c) &&
      ext(from) === ext(to) &&
      from.normalize('NFC').toLowerCase() !== to.normalize('NFC').toLowerCase()
    );
  };

  async function sweep(): Promise<void> {
    const keep = deps.undoLog.snapshots();
    const files = await readdir(deps.undoDir).catch(() => [] as string[]);
    for (const f of files)
      if (!keep.has(f)) await unlink(join(deps.undoDir, f)).catch(() => undefined);
  }

  async function apply(edits: readonly TagEdit[]): Promise<Result<object>> {
    const have = rows(edits.map((e) => e.trackId));
    const todo = edits.flatMap((e) => {
      const r = have.get(e.trackId);
      const tags = Object.keys(e.set).length > 0;
      if (!r || (tags && !taggable(r.rel)) || (e.rename && !validRename(r.rel, e.rename)))
        return [];
      return tags || e.rename ? [{ e, r }] : [];
    });
    if (todo.length === 0) return err('TAGS_NOTHING', 'error.tags.nothing');
    // The user's own files: they say yes to this list first (security.md §8, ADR-272).
    const own = todo.filter(({ r }) => r.mode !== 'managed');
    if (own.length > 0) {
      const names = own.slice(0, LISTED).map(({ r }) => r.rel);
      if (own.length > LISTED) names.push(t('tags.confirm.more', { count: own.length - LISTED }));
      const yes = await deps.confirm({
        message: t('tags.confirm.title', { count: own.length }),
        detail: `${t('tags.confirm.detail')}\n\n${names.join('\n')}`,
        yes: t('tags.confirm.yes'),
      });
      if (!yes) return ok({});
    }

    const files: FileUndo[] = [];
    const roots = new Set<number>();
    let failed = 0;
    for (const { e, r } of todo) {
      const root = deps.roots.get(r.rootId);
      if (!root) {
        failed++;
        continue;
      }
      let before: TagSnapshot | null = null;
      if (Object.keys(e.set).length > 0) {
        const w = await write(root.path, r.rel, { props: toProps(e.set), pictures: null });
        if (!w.ok) {
          log.warn('a tag write failed', w.error.code);
          failed++;
          continue;
        }
        before = w.value.before;
      }
      let rel = r.rel;
      if (e.rename) {
        const m = await move(root.path, r.rel, e.rename).catch(() => null);
        if (m?.ok) {
          rel = m.value;
          moved.run(rel, r.id);
        } else failed++;
      }
      stale.run(r.id);
      roots.add(r.rootId);
      if (before || rel !== r.rel)
        files.push({
          trackId: r.id,
          rootId: r.rootId,
          rel,
          from: rel === r.rel ? null : r.rel,
          before,
        });
    }

    let undo: number | undefined;
    if (files.length > 0) {
      const snapshot = `${randomUUID()}.json`;
      await mkdir(deps.undoDir, { recursive: true });
      await writeFileAtomic(join(deps.undoDir, snapshot), encode({ version: 1, files }));
      deps.undoLog.push({
        kind: files.some((f) => f.before) ? 'tag_edit' : 'file_move',
        payload: { snapshot, trackIds: files.map((f) => f.trackId) },
      });
      undo = deps.undoLog.newest() ?? undefined;
      await sweep();
    }
    for (const id of roots) await deps.rescan(id);
    if (files.length > 0)
      deps.notify({
        level: 'info',
        messageKey: 'notice.tags.saved',
        params: { count: files.length },
        ...(undo === undefined ? {} : { undo }),
      });
    if (failed > 0)
      deps.notify({
        level: 'warning',
        messageKey: 'notice.tags.failed',
        params: { count: failed },
      });
    return ok({});
  }

  async function undo(p: FilesUndo): Promise<void> {
    let snap: SnapshotFile | null = null;
    try {
      const raw: unknown = JSON.parse(await readFile(join(deps.undoDir, p.snapshot), 'utf8'));
      snap = SnapshotFileSchema.parse(raw);
    } catch (e) {
      log.warn('an undo snapshot is unreadable', e);
    }
    await sweep();
    if (!snap) {
      deps.notify({ level: 'warning', messageKey: 'notice.undo.invalid' });
      return;
    }
    const roots = new Set<number>();
    let done = 0;
    for (const f of snap.files.toReversed()) {
      // Where the library has the file now: the edit's rename, or a move since.
      const at = where.get(f.trackId) as { rootId: number; rel: string } | undefined;
      const root = at && deps.roots.get(at.rootId);
      if (!at || !root) continue;
      let ok = true;
      if (f.before) {
        const w = await write(root.path, at.rel, f.before, f.before.id3v1);
        if (!w.ok) log.warn('an undo write failed', w.error.code);
        ok = w.ok;
      }
      if (f.from && ok) {
        const m = await move(root.path, at.rel, f.from).catch(() => null);
        if (m?.ok) moved.run(m.value, f.trackId);
        ok = m?.ok ?? false;
      }
      stale.run(f.trackId);
      roots.add(at.rootId);
      if (ok) done++;
    }
    for (const id of roots) await deps.rescan(id);
    const missed = snap.files.length - done;
    deps.notify(
      missed === 0
        ? { level: 'info', messageKey: 'notice.undo.tags', params: { count: done } }
        : { level: 'warning', messageKey: 'notice.undo.tagsSome', params: { count: missed } },
    );
  }

  async function lookup(
    ids: readonly number[],
  ): Promise<Result<{ trackId: number; set: TagChanges }[]>> {
    if (!deps.settings.get('tags.autoTag')) return err('AUTOTAG_OFF', 'error.tags.autoTagOff');
    if (deps.settings.get('network.offline')) return err('OFFLINE', 'error.net.offline');
    const fingerprints = (await deps.acoustid.status()) === 'ready';
    const out: { trackId: number; set: TagChanges }[] = [];
    for (const r of rows(ids.slice(0, LOOKUP_MAX)).values()) {
      const v = valuesOf(r);
      const durationS = r.durationMs === null ? null : r.durationMs / 1000;
      const group = r.albumId === null ? null : `album:${String(r.albumId)}`;
      const info = {
        title: v.title,
        artists: v.artists,
        album: v.album || null,
        albumArtists: v.albumArtists,
        track: v.track,
        trackTotal: v.trackTotal,
        disc: v.disc,
        discTotal: v.discTotal,
        year: v.year,
        genres: v.genres,
      };
      let found = v.artists.length > 0 ? await deps.enrich(info, durationS, group) : null;
      // A file its tags can't name: AcoustID names it from its audio (phase-4 §4.6).
      const root = deps.roots.get(r.rootId);
      if (!found && fingerprints && root) {
        const heard = await deps.acoustid.identify(
          { path: abs(root.path, r.rel), root: root.path },
          r.durationMs,
        );
        if (heard) found = await deps.enrich({ ...info, ...heard }, durationS, group);
      }
      if (!found) continue;
      const n = found.info;
      const set = changes(v, {
        ...v,
        title: n.title,
        artists: n.artists,
        album: n.album ?? v.album,
        albumArtists: n.albumArtists,
        track: n.track,
        trackTotal: n.trackTotal,
        disc: n.disc,
        discTotal: n.discTotal,
        year: n.year,
      });
      if (Object.keys(set).length > 0) out.push({ trackId: r.id, set });
    }
    return ok(out);
  }

  onMainCommand('tags.apply', ({ edits }) => serial(() => apply(edits)));

  return {
    load: (ids, albums) =>
      [
        ...rows(albums ? (albumMates.all({ ids: JSON.stringify(ids) }) as number[]) : ids).values(),
      ].map((r) => ({
        id: r.id,
        rootId: r.rootId,
        mode: r.mode,
        rel: r.rel,
        albumId: r.albumId,
        writable: taggable(r.rel) !== null,
        values: valuesOf(r),
      })),
    lookup,
    autoTagState: () => deps.acoustid.status(),
    apply: (edits) => serial(() => apply(edits)),
    undo: (p) => serial(() => undo(p)),
    sweep,
  };
}
