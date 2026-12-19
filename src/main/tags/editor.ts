// The tag editor in main (phase-4 §4.6): loads what the editor shows, writes what its preview
// showed, and undoes it. Every write goes through TagWriter (ADR-009), and its snapshot of the
// previous tags and pictures goes into the undo log (data-model.md §Undo, ADR-270). Files in a
// folder the user watches are their own: changing them asks first in a native dialog that names
// the files (security.md §8, ADR-272). A rename files the track the way downloads are filed
// (naming.md); its undo puts the file back under exactly its old name. The library rescans each
// file it changed.
import { randomUUID } from 'node:crypto';
import { mkdir, open, readdir, readFile, realpath, rmdir, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import { sanitizeComponent, tagText } from '../../shared/sanitize';
import { RelPathSchema } from '../../shared/scanner-protocol';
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
import { claim, fileInto } from '../downloads/filing';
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
/** One file's undo: one line of the snapshot file (JSON Lines, ADR-270). */
const FileUndoSchema = z.object({
  trackId: z.number().int().positive(),
  rootId: z.number().int().positive(),
  /** Where the edit left the file, and where it was before a rename (null: not renamed). */
  rel: RelPathSchema,
  from: RelPathSchema.nullable(),
  before: z
    .object({
      props: z.record(z.string(), z.array(z.string())),
      pictures: z
        .array(z.object({ data: b64, mime: z.string(), type: z.string(), description: z.string() }))
        .nullable(),
      id3v1: b64.nullable(),
    })
    .nullable(),
});
type FileUndo = z.output<typeof FileUndoSchema>;

const line = (f: FileUndo): string =>
  `${JSON.stringify(f, (_k, v: unknown) =>
    v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v,
  )}\n`;
/** The lines that parse; a line torn by a crash mid-append is skipped. */
const parseLines = (text: string): FileUndo[] =>
  text.split('\n').flatMap((l) => {
    try {
      const r = FileUndoSchema.safeParse(JSON.parse(l));
      return r.success ? [r.data] : [];
    } catch {
      return [];
    }
  });
const kindOf = (files: readonly { before: unknown }[]): 'tag_edit' | 'file_move' =>
  files.some((f) => f.before) ? 'tag_edit' : 'file_move';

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
  /** A stored cover's original bytes, for an edit that embeds it (ADR-294). */
  cover: (hash: string) => Promise<Pick<Picture, 'data' | 'mime'> | null>;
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
  /**
   * Auto-tag proposals by track against the editor's current values, never written: the editor
   * shows them as a diff.
   */
  lookup(
    items: readonly { id: number; values: TagValues }[],
  ): Promise<Result<{ trackId: number; set: TagChanges }[]>>;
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
  const setPath = sqlite.prepare('UPDATE tracks SET rel_path = ? WHERE id = ?');
  // Another row still holding the path the file now has is stale: the name was free to claim,
  // so its file is gone. It stays as a missing track under a path no file has (ADR-273).
  const ghost = sqlite.prepare(`UPDATE tracks SET rel_path = rel_path || '#gone-' || id,
    missing_since = coalesce(missing_since, ?)
    WHERE root_id = (SELECT root_id FROM tracks WHERE id = ?) AND rel_path = ? AND id != ?`);
  const moved = {
    run: sqlite.transaction((rel: string, id: number) => {
      ghost.run(Date.now(), id, rel, id);
      setPath.run(rel, id);
    }),
  };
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
    commit?: (before: TagSnapshot) => Promise<boolean>,
  ) =>
    deps.writer.write(abs(root, rel), patch, {
      within: root,
      id3v2Version: deps.settings.get('tags.id3v2Version'),
      preserve: true,
      id3v1,
      ...(commit ? { commit } : {}),
      signal: new AbortController().signal,
      timeoutMs: WRITE_TIMEOUT_MS,
    });

  /** Removes the folders a move left empty, up to the root. */
  async function tidy(dir: string, realRoot: string): Promise<void> {
    for (; isInside(dir, realRoot); dir = dirname(dir)) {
      const gone = await rmdir(dir).then(
        () => true,
        () => false,
      );
      if (!gone) return;
    }
  }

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
    await tidy(dirname(real), realRoot);
    return ok(filed.value.rel);
  }

  /**
   * Undo of a rename: the file goes back to exactly `to`, its old path, not re-sanitized, so the
   * user's own names survive (ADR-273). Folders are made one at a time and realpath-checked
   * inside the root; a name taken since is never replaced, and the file then stays put.
   */
  async function putBack(root: string, rel: string, to: string): Promise<boolean> {
    const realRoot = await realpath(root);
    const src = await realpath(abs(root, rel)).catch(() => null);
    if (!src || !isInside(src, realRoot)) return false;
    const dirs = to.split('/');
    const name = dirs.pop() ?? '';
    let dir = realRoot;
    for (const part of dirs) {
      const next = join(dir, part);
      await mkdir(next).catch((e: unknown) => {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      });
      dir = await realpath(next);
      if (!isInside(dir, realRoot)) return false;
    }
    if ((await claim(src, join(dir, name))) !== 'claimed') return false;
    await tidy(dirname(src), realRoot);
    return true;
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
    const tagsOf = (e: TagEdit): boolean => Object.keys(e.set).length > 0 || e.cover !== undefined;
    const todo = edits.flatMap((e) => {
      const r = have.get(e.trackId);
      const tags = tagsOf(e);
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

    // The entry goes in first, and each file's line before its new tags replace the old (the
    // tagger waits for it), so a crash or a quit at any moment keeps the undo of every file
    // changed (ADR-270, ADR-466). A rename's line follows the rename, superseding the first.
    const snapshot = `${randomUUID()}.jsonl`;
    await mkdir(deps.undoDir, { recursive: true });
    const fh = await open(join(deps.undoDir, snapshot), 'wx', 0o600);
    deps.undoLog.push({
      kind: kindOf(todo.map(({ e }) => ({ before: tagsOf(e) }))),
      payload: { snapshot, trackIds: todo.map(({ r }) => r.id) },
    });
    const entry = deps.undoLog.newest();
    const roots = new Set<number>();
    let saved = 0;
    let failed = 0;
    let undoable = true as boolean; // set false by `keep`, which TypeScript can't see
    let lines = 0;
    /** Appends a file's undo line; false when it can't be saved, and the batch stops. */
    const keep = async (f: FileUndo): Promise<boolean> => {
      try {
        await fh.appendFile(line(f));
        await fh.sync();
        lines++;
        return true;
      } catch (x) {
        // No undo for what comes next: stop rather than change files it can't put back.
        log.error('the undo snapshot could not be saved; the edit stopped', x);
        return (undoable = false);
      }
    };
    try {
      for (const [i, { e, r }] of todo.entries()) {
        const root = deps.roots.get(r.rootId);
        if (!root) {
          failed++;
          continue;
        }
        const file = { trackId: r.id, rootId: r.rootId, rel: r.rel, from: null };
        let before: TagSnapshot | null = null;
        if (tagsOf(e)) {
          const cover = e.cover === undefined ? null : await deps.cover(e.cover);
          if (e.cover !== undefined && !cover) {
            failed++;
            continue;
          }
          const pictures = cover && [{ ...cover, type: 'FrontCover', description: '' }];
          let committed = false as boolean; // set in the commit callback
          const w = await write(root.path, r.rel, { props: toProps(e.set), pictures }, null, (b) =>
            keep({ ...file, before: b }).then((k) => (committed = k)),
          );
          if (!undoable) {
            failed += todo.length - i;
            break;
          }
          if (!w.ok) {
            log.warn('a tag write failed', w.error.code);
            failed++;
            // Past its commit the file may have changed: the library reads it again.
            if (committed) {
              stale.run(r.id);
              roots.add(r.rootId);
            }
            continue;
          }
          before = w.value.before;
          saved++;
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
        if (rel === r.rel) continue;
        // ponytail: a crash between the rename and this line loses the way back to the old
        // name (never the file or its tags); writing the line first needs the name filing picks.
        if (!(await keep({ ...file, rel, from: r.rel, before }))) {
          failed += todo.length - i - 1;
          break;
        }
        if (!before) saved++;
      }
    } finally {
      await fh.close();
    }
    // A line saved for a write whose answer never came stays: that file may have changed.
    if (lines === 0 && entry !== null) deps.undoLog.pop(entry);
    await sweep();
    for (const id of roots) await deps.rescan(id);
    if (saved > 0)
      deps.notify({
        level: 'info',
        messageKey: 'notice.tags.saved',
        params: { count: saved },
        ...(entry === null ? {} : { undo: entry }),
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
    const text = await readFile(join(deps.undoDir, p.snapshot), 'utf8').catch((e: unknown) => {
      log.warn('an undo snapshot is unreadable', e);
      return null;
    });
    await sweep(); // the popped entry's snapshot goes once it has been read
    if (text === null) {
      deps.notify({ level: 'warning', messageKey: 'notice.undo.invalid' });
      return;
    }
    // A file's last line wins: a rename's line supersedes the one its tag write left (ADR-466).
    const files = [...new Map(parseLines(text).map((f) => [f.trackId, f])).values()];
    const roots = new Set<number>();
    /** Files that couldn't be put back now (busy, or their old name taken): undo tries again. */
    const left: FileUndo[] = [];
    let gone = 0;
    for (const f of files.toReversed()) {
      // Where the library has the file now: the edit's rename, or a move since.
      const at = where.get(f.trackId) as { rootId: number; rel: string } | undefined;
      const root = at && deps.roots.get(at.rootId);
      if (!at || !root) {
        gone++;
        continue;
      }
      let done = true;
      if (f.before) {
        const w = await write(root.path, at.rel, f.before, f.before.id3v1);
        if (!w.ok) log.warn('an undo write failed', w.error.code);
        done = w.ok;
      }
      if (done && f.from !== null && f.from !== at.rel) {
        const to = f.from;
        done = await putBack(root.path, at.rel, to).catch(() => false);
        if (done) moved.run(to, f.trackId);
      }
      stale.run(f.trackId);
      roots.add(at.rootId);
      if (!done) left.push({ ...f, rel: at.rel });
    }
    for (const id of roots) await deps.rescan(id);
    let retry: number | null = null;
    if (left.length > 0) {
      const snapshot = `${randomUUID()}.jsonl`;
      await writeFileAtomic(join(deps.undoDir, snapshot), left.toReversed().map(line).join(''));
      deps.undoLog.push({
        kind: kindOf(left),
        payload: { snapshot, trackIds: left.map((f) => f.trackId) },
      });
      retry = deps.undoLog.newest();
    }
    const missed = left.length + gone;
    deps.notify(
      missed === 0
        ? { level: 'info', messageKey: 'notice.undo.tags', params: { count: files.length } }
        : {
            level: 'warning',
            messageKey: 'notice.undo.tagsSome',
            params: { count: missed },
            ...(retry === null ? {} : { undo: retry }),
          },
    );
  }

  async function lookup(
    items: readonly { id: number; values: TagValues }[],
  ): Promise<Result<{ trackId: number; set: TagChanges }[]>> {
    if (!deps.settings.get('tags.autoTag')) return err('AUTOTAG_OFF', 'error.tags.autoTagOff');
    if (deps.settings.get('network.offline')) return err('OFFLINE', 'error.net.offline');
    const fingerprints = (await deps.acoustid.status()) === 'ready';
    const out: { trackId: number; set: TagChanges }[] = [];
    const asked = items.slice(0, LOOKUP_MAX);
    const have = rows(asked.map((i) => i.id));
    // The editor's values, not the library's: tags filled in from file names count (ADR-274).
    for (const { id, values: v } of asked) {
      const r = have.get(id);
      if (!r) continue;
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
