// The library manifest (phase-5 §5.4, ADR-348): a JSON file listing every downloaded track's
// sources, tags and manual-playlist membership. No audio and no path is ever in it. "Rebuild from
// manifest" reads one back (zod-checked, size-capped), shows what it would do, and only after the
// user confirms makes its playlists (songs the library lacks as ghost rows that remember their
// source) and queues the downloads, which the downloads queue runs under its rate budget. Each
// finished download fills the ghost rows that wait for its source.
import { randomBytes } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { basename } from 'node:path';
import type Database from 'better-sqlite3';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  MANIFEST_FORMAT,
  MANIFEST_MAX_BYTES,
  MANIFEST_VERSION,
  ManifestSchema,
  ManifestSourceSchema,
  type Manifest,
  type ManifestTrack,
  type PortabilityState,
} from '../../shared/portability';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import { onMainCommand } from '../commands/dispatcher';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('manifest');

interface TrackRow {
  id: number;
  title: string;
  artists: string;
  album: string | null;
  albumArtist: string | null;
  trackNo: number | null;
  discNo: number | null;
  year: number | null;
  genres: string;
  durationMs: number | null;
  isrc: string | null;
}

const strings = (json: string): string[] => {
  try {
    const v: unknown = JSON.parse(json);
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && s !== '') : [];
  } catch {
    return [];
  }
};

/** The manifest of this library now: tracks with a web source, and the manual playlists' order. */
export function buildManifest(sqlite: Database.Database, now: number): Manifest {
  const sources = new Map<number, ManifestTrack['sources']>();
  for (const s of sqlite
    .prepare(
      `SELECT track_id AS trackId, kind, source_id AS id, url FROM track_sources
       WHERE url IS NOT NULL ORDER BY track_id, downloaded_at`,
    )
    .all() as { trackId: number; kind: string; id: string; url: string }[]) {
    const parsed = ManifestSourceSchema.safeParse({ kind: s.kind, id: s.id, url: s.url });
    if (!parsed.success) continue; // a local file's source, or a link no download could use
    const list = sources.get(s.trackId) ?? [];
    if (list.length < 10) list.push(parsed.data);
    sources.set(s.trackId, list);
  }
  const rows = sqlite
    .prepare(
      `SELECT t.id, t.title,
         (SELECT json_group_array(a.name ORDER BY ta.role = 'featured', ta.position)
          FROM track_artists ta JOIN artists a ON a.id = ta.artist_id
          WHERE ta.track_id = t.id AND ta.role != 'remixer') AS artists,
         al.title AS album, aa.name AS albumArtist, t.track_no AS trackNo, t.disc_no AS discNo,
         t.year, t.genres_json AS genres, t.duration_ms AS durationMs, t.isrc
       FROM json_each(?) j JOIN tracks t ON t.id = j.value
         LEFT JOIN albums al ON al.id = t.album_id
         LEFT JOIN artists aa ON aa.id = al.album_artist_id
       ORDER BY t.id`,
    )
    .all(JSON.stringify([...sources.keys()])) as TrackRow[];
  const tracks = rows.map((r): ManifestTrack => ({
    id: r.id,
    sources: sources.get(r.id) ?? [],
    title: r.title,
    artists: strings(r.artists),
    album: r.album,
    albumArtist: r.albumArtist,
    trackNo: r.trackNo,
    discNo: r.discNo,
    year: r.year,
    genres: strings(r.genres),
    durationMs: r.durationMs,
    isrc: r.isrc,
  }));
  const listed = new Set(tracks.map((t) => t.id));
  const playlists = (
    sqlite
      // A linked playlist is a list of songs too (phase-3 §3.6); its link stays with this library.
      .prepare(
        `SELECT id, name FROM playlists WHERE kind IN ('manual', 'linked') ORDER BY position, id`,
      )
      .all() as { id: number; name: string }[]
  )
    .map((p) => ({
      name: p.name,
      tracks: (
        sqlite
          .prepare(
            `SELECT track_id FROM playlist_items WHERE playlist_id = ? AND track_id IS NOT NULL
             ORDER BY position, id`,
          )
          .pluck()
          .all(p.id) as number[]
      ).filter((id) => listed.has(id)),
    }))
    .filter((p) => p.tracks.length > 0);
  // What this build writes, it must read back: a check before the file is written.
  return ManifestSchema.parse({
    format: MANIFEST_FORMAT,
    version: MANIFEST_VERSION,
    exportedAt: now,
    tracks,
    playlists,
  });
}

/** Reads and checks a manifest file: never more than the cap, never anything but the schema. */
export async function readManifest(path: string): Promise<Result<Manifest>> {
  const st = await stat(path).catch(() => null);
  if (!st?.isFile()) return err('MANIFEST_UNREADABLE', 'error.manifest.unreadable');
  if (st.size > MANIFEST_MAX_BYTES) return err('MANIFEST_TOO_LARGE', 'error.manifest.tooLarge');
  let json: unknown;
  try {
    json = JSON.parse(await readFile(path, 'utf8'));
  } catch {
    return err('MANIFEST_INVALID', 'error.manifest.invalid');
  }
  const parsed = ManifestSchema.safeParse(json);
  if (!parsed.success) {
    log.warn('manifest refused', parsed.error.issues.length, 'issue(s)');
    return err('MANIFEST_INVALID', 'error.manifest.invalid');
  }
  return ok(parsed.data);
}

export interface ManifestDeps {
  sqlite: Database.Database;
  /** A native save dialog for the manifest; the path chosen, or null. */
  saveFile(defaultName: string): Promise<string | null>;
  /** A native open dialog for a manifest; the path chosen, or null. */
  pickFile(): Promise<string | null>;
  /** A new manual playlist named `name` (or "name 2"…); its ID. */
  createPlaylist(name: string): number;
  /** Queues these links, each its own song, in the downloads queue (rate budget and all). */
  queue(urls: string[]): Promise<Result<unknown>>;
  notify(n: EventPayload<'app.notice'>): void;
  changed(): void;
  playlistsChanged(): void;
  now?: () => number;
}

export interface Manifests {
  state(): PortabilityState['manifest'];
  /** A download of `kind`/`sourceId` became `trackId`: ghost rows waiting for it get it. */
  filled(kind: string, sourceId: string, trackId: number): void;
}

/** What a rebuild would do; the manifest waits in memory until confirmed. */
interface Pending {
  token: string;
  file: string;
  manifest: Manifest;
  /** Manifest track ID → the library's track, for songs it has already. */
  owned: Map<number, number>;
}

export function createManifests(deps: ManifestDeps): Manifests {
  const { sqlite } = deps;
  const now = deps.now ?? Date.now;
  let pending: Pending | null = null;
  const known = sqlite
    .prepare('SELECT track_id FROM track_sources WHERE kind = ? AND source_id = ?')
    .pluck();
  const fill = sqlite.prepare(
    `UPDATE playlist_items SET track_id = ?, ghost_json = NULL, ghost_reason = NULL
     WHERE track_id IS NULL AND ghost_reason = 'unmatched'
       AND json_extract(ghost_json, '$.source.kind') = ?
       AND json_extract(ghost_json, '$.source.id') = ?`,
  );
  const addRow = sqlite.prepare(
    `INSERT INTO playlist_items (playlist_id, track_id, ghost_json, ghost_reason, position)
     VALUES (?, ?, ?, ?, ?)`,
  );

  const ownedOf = (m: Manifest): Map<number, number> => {
    const owned = new Map<number, number>();
    for (const t of m.tracks)
      for (const s of t.sources) {
        const id = known.get(s.kind, s.id) as number | undefined;
        if (id !== undefined) {
          owned.set(t.id, id);
          break;
        }
      }
    return owned;
  };

  /** The playlists, in one transaction: songs the library has, and ghosts for the rest. */
  const makePlaylists = sqlite.transaction((p: Pending): number => {
    const byId = new Map(p.manifest.tracks.map((t) => [t.id, t]));
    let made = 0;
    for (const list of p.manifest.playlists) {
      const entries = list.tracks.flatMap((id) => byId.get(id) ?? []);
      if (entries.length === 0) continue;
      const playlistId = deps.createPlaylist(list.name);
      entries.forEach((t, i) => {
        const trackId = p.owned.get(t.id) ?? null;
        const [source] = t.sources;
        const ghost =
          trackId === null && source
            ? JSON.stringify({
                title: t.title,
                artists: t.artists,
                album: t.album,
                durationMs: t.durationMs,
                source: { kind: source.kind, id: source.id },
              })
            : null;
        addRow.run(playlistId, trackId, ghost, ghost && 'unmatched', i + 1);
      });
      made++;
    }
    return made;
  });

  onMainCommand('manifest.export', async () => {
    const date = new Date(now()).toISOString().slice(0, 10);
    const file = await deps.saveFile(`${MANIFEST_FORMAT}-${date}.json`);
    if (file === null) return ok({});
    let manifest: Manifest;
    try {
      manifest = buildManifest(sqlite, now());
      await writeFileAtomic(file, `${JSON.stringify(manifest, null, 1)}\n`, 0o644);
    } catch (e) {
      log.warn('manifest export failed', e);
      deps.notify({ level: 'error', messageKey: 'error.manifest.exportFailed' });
      return err('MANIFEST_EXPORT_FAILED', 'error.manifest.exportFailed');
    }
    deps.notify({
      level: 'info',
      messageKey: 'notice.manifest.exported',
      params: { count: manifest.tracks.length },
    });
    return ok({});
  });

  onMainCommand('manifest.open', async () => {
    const file = await deps.pickFile();
    if (file === null) return ok({});
    const r = await readManifest(file);
    if (!r.ok) return r;
    pending = {
      token: randomBytes(16).toString('hex'),
      file: tagText(basename(file), 255),
      manifest: r.value,
      owned: ownedOf(r.value),
    };
    deps.changed();
    return ok({});
  });

  onMainCommand('manifest.discard', () => {
    pending = null;
    deps.changed();
  });

  onMainCommand('manifest.rebuild', async ({ token }) => {
    const p = pending;
    if (p?.token !== token) return err('MANIFEST_GONE', 'error.manifest.gone');
    pending = null;
    deps.changed();
    // Owned again now: something may have been downloaded since the preview.
    p.owned = ownedOf(p.manifest);
    let playlists: number;
    try {
      playlists = makePlaylists(p);
    } catch (e) {
      log.error('manifest playlists could not be saved', e);
      return err('MANIFEST_SAVE_FAILED', 'error.manifest.saveFailed');
    }
    deps.playlistsChanged();
    // One queue call per site: the queue keeps a batch's links to its first link's site.
    const bySite = new Map<string, string[]>();
    for (const t of p.manifest.tracks) {
      const source = t.sources[0];
      if (p.owned.has(t.id) || !source) continue;
      const host = new URL(source.url).host;
      bySite.set(host, [...(bySite.get(host) ?? []), source.url]);
    }
    let queued = 0;
    const told = new Set<string>();
    for (const urls of bySite.values()) {
      const unique = [...new Set(urls)];
      const r = await deps.queue(unique);
      if (r.ok) queued += unique.length;
      // One site refused (its name resolves locally, say) leaves the others to go; each reason
      // is told once.
      else if (!told.has(r.error.messageKey)) {
        told.add(r.error.messageKey);
        deps.notify({ level: 'warning', messageKey: r.error.messageKey });
      }
    }
    deps.notify({
      level: 'info',
      messageKey: 'notice.manifest.rebuilt',
      params: { queued, playlists },
    });
    return ok({});
  });

  return {
    state() {
      if (!pending) return null;
      const toDownload = pending.manifest.tracks.filter((t) => !pending?.owned.has(t.id));
      return {
        token: pending.token,
        file: pending.file,
        tracks: pending.manifest.tracks.length,
        owned: pending.owned.size,
        toDownload: toDownload.length,
        playlists: pending.manifest.playlists.length,
        hosts: [
          ...new Set(
            toDownload.flatMap((t) => (t.sources[0] ? [new URL(t.sources[0].url).host] : [])),
          ),
        ].slice(0, 20),
      };
    },
    filled(kind, sourceId, trackId) {
      if (fill.run(trackId, kind, sourceId).changes > 0) deps.playlistsChanged();
    },
  };
}
