// Folders and portability (phase-5 §5.4): watch folders, the portable library, device sync and
// the library manifest. What crosses IPC, what a manifest file may hold, and their limits.
import { z } from 'zod';
import { APP_SLUG } from './constants';
import { PlaylistNameSchema } from './library';

/** A portable library's lock with no heartbeat for this long is stale (phase-5 §5.4). */
export const LOCK_STALE_MS = 2 * 60_000;
/** How often an open portable library's lock is rewritten. */
export const LOCK_BEAT_MS = 30_000;
/** At most this many watch folders. */
export const WATCH_FOLDERS_MAX = 20;

/** A watch folder (hidden setting `watch.folders`: it holds a path, ADR-032). */
export const WatchFolderSchema = z.object({
  id: z.string().regex(/^[0-9a-f]{8}$/),
  path: z.string().min(1).max(4096),
  /** The user's rule: new songs are imported at once instead of offered (ADR-340). */
  auto: z.boolean(),
  /** Songs older than this (when the folder was added) are never offered. */
  since: z.number().int(),
});
export type WatchFolder = z.output<typeof WatchFolderSchema>;

/** Device sync's output: the file as it is, or MP3 at a bitrate (phase-5 §5.4). */
export const SYNC_FORMATS = ['original', 'mp3-320', 'mp3-192', 'mp3-128'] as const;
export type SyncFormat = (typeof SYNC_FORMATS)[number];

const int = z.number().int();
const text = z.string().max(1000);

/** The manifest's own name and version: anything else is not a manifest this build reads. */
export const MANIFEST_FORMAT = `${APP_SLUG}-manifest`;
export const MANIFEST_VERSION = 1;
export const MANIFEST_EXT = 'json';
/** A manifest file larger than this is refused before it is read. */
export const MANIFEST_MAX_BYTES = 64 * 1024 * 1024;
const MANIFEST_TRACKS_MAX = 100_000;

/** Where a downloaded track came from: its `track_sources` row. */
export const ManifestSourceSchema = z.object({
  kind: z.string().min(1).max(50),
  id: z.string().min(1).max(500),
  url: z.url({ protocol: /^https?$/ }).max(2048),
});

/** One downloaded track: where it came from and its tags. No audio, no path (phase-5 §5.4). */
export const ManifestTrackSchema = z.object({
  /** The track's ID in the library that wrote the manifest; its playlists refer to it. */
  id: int.positive(),
  sources: z.array(ManifestSourceSchema).min(1).max(10),
  title: text,
  artists: z.array(text).max(50),
  album: text.nullable(),
  albumArtist: text.nullable(),
  trackNo: int.nonnegative().nullable(),
  discNo: int.nonnegative().nullable(),
  year: int.nullable(),
  genres: z.array(text).max(50),
  durationMs: int.nonnegative().nullable(),
  isrc: z.string().max(100).nullable(),
});
export type ManifestTrack = z.output<typeof ManifestTrackSchema>;

export const ManifestSchema = z.object({
  format: z.literal(MANIFEST_FORMAT),
  version: z.literal(MANIFEST_VERSION),
  exportedAt: int,
  tracks: z.array(ManifestTrackSchema).max(MANIFEST_TRACKS_MAX),
  /** Manual playlists, their downloaded tracks in order, by manifest track ID. */
  playlists: z
    .array(
      z.object({
        name: PlaylistNameSchema,
        tracks: z.array(int.positive()).max(MANIFEST_TRACKS_MAX),
      }),
    )
    .max(10_000),
});
export type Manifest = z.output<typeof ManifestSchema>;

/** What the Folders and Sync views show; paths only for display (home as `~`, ADR-032). */
export const PortabilityStateSchema = z.object({
  /** The portable library this run opened; null for the one in the app's profile. */
  portable: z
    .object({
      name: z.string(),
      path: z.string(),
      /** The folder can't be written: a copy is open and nothing is saved (ADR-344). */
      readOnly: z.boolean(),
      /** A network share: rollback journal with exclusive locking (ADR-343). */
      network: z.boolean(),
    })
    .nullable(),
  watch: z.object({
    folders: z.array(
      z.object({
        id: z.string(),
        name: z.string(),
        path: z.string(),
        auto: z.boolean(),
        available: z.boolean(),
      }),
    ),
    /** New songs waiting for the user: import or dismiss (ADR-340). */
    offers: z
      .array(
        z.object({
          id: z.string(),
          folderId: z.string(),
          name: z.string(),
          size: int,
          importing: z.boolean(),
        }),
      )
      .max(200),
    /** Songs waiting in all: the list shows the first 200. */
    waiting: int,
  }),
  sync: z.object({
    destination: z.string().nullable(),
    running: z.object({ done: int, total: int, failed: int }).nullable(),
    last: z
      .object({
        at: int,
        written: int,
        unchanged: int,
        failed: int,
        playlists: int,
      })
      .nullable(),
  }),
  /** A manifest read and checked, waiting for the user to rebuild from it. */
  manifest: z
    .object({
      token: z.string(),
      file: z.string(),
      tracks: int,
      owned: int,
      toDownload: int,
      playlists: int,
      hosts: z.array(z.string()),
    })
    .nullable(),
});
export type PortabilityState = z.output<typeof PortabilityStateSchema>;
