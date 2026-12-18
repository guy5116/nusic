// Imported listening history (phase-3 §3.7, ADR-450 to ADR-457): the plays the parser utility
// reads out of a Spotify or ListenBrainz export, or Last.fm's API, and the imports the Stats page
// lists. Imported plays are labelled (`plays.source`), never scrobbled, and leave as a batch.
import { z } from 'zod';
import { FIELD_MAX, ISRC, MBID } from './playlist-import';

export const HISTORY_SOURCES = ['spotify', 'lastfm', 'listenbrainz'] as const;
export const HistorySourceSchema = z.enum(HISTORY_SOURCES);
export type HistorySource = z.infer<typeof HistorySourceSchema>;

/** Plays one import keeps: the newest; the rest are counted as left out. */
export const HISTORY_MAX = 500_000;
/** Plays one file may hold (a 32 MiB file of Spotify's shortest rows). */
export const HISTORY_FILE_MAX = 300_000;
/** Files one import reads, folders searched included. */
export const HISTORY_FILES_MAX = 1_000;
/** Shorter listens are not kept, as local ones aren't (ADR-260). */
export const LISTEN_MIN_MS = 2_000;
/** A listen of this long counts as a play when the track's length is unknown (ADR-260). */
export const PLAY_MIN_MS = 30_000;
/** Imports the Stats page lists. */
export const HISTORY_LISTED = 200;

// tagText caps code points; one may take two UTF-16 units.
const str = z.string().max(2 * FIELD_MAX);
const count = z.number().int().nonnegative();

/** One listen as a service recorded it. */
export const HistoryPlaySchema = z.object({
  /** When it started playing, epoch ms UTC. */
  at: count,
  /** How long it played; 0 when the source doesn't say (a scrobble). */
  ms: count.max(86_400_000),
  /** It counted as a play (ADR-260); every scrobble does. */
  completed: z.boolean(),
  skipped: z.boolean(),
  title: str.min(1),
  artists: z.array(str).max(50),
  album: str.nullable(),
  isrc: z.string().regex(ISRC).nullable(),
  /** A MusicBrainz recording ID. */
  mbid: z.string().regex(MBID).nullable(),
});
export type HistoryPlay = z.infer<typeof HistoryPlaySchema>;

/**
 * The parser utility's answer for one history file. Spotify's two histories are told apart: the
 * basic one repeats part of the extended one, so each becomes its own import (ADR-452).
 */
export const HistoryFileSchema = z.object({
  format: z.enum(['spotify', 'spotify-basic', 'listenbrainz']),
  plays: z.array(HistoryPlaySchema).max(HISTORY_FILE_MAX),
  /** Entries left out: podcasts, audiobooks, videos, listens under 2 s, unreadable rows. */
  skipped: count,
});
export type HistoryFile = z.infer<typeof HistoryFileSchema>;

/** An import as the Stats page lists it. */
export const HistoryImportSchema = z.object({
  id: z.number().int().positive(),
  source: HistorySourceSchema,
  /** The file or folder chosen, or the Last.fm account. */
  name: z.string().max(300),
  createdAt: count,
  plays: count,
  /** Plays that are songs in the library now. */
  matched: count,
  /** Left out: already in the history, too short, not music, or past the cap. */
  skipped: count,
  /** The oldest and newest play. */
  from: count.nullable(),
  to: count.nullable(),
});
export type HistoryImport = z.infer<typeof HistoryImportSchema>;

export const HistoryStateSchema = z.object({
  imports: z.array(HistoryImportSchema).max(HISTORY_LISTED),
  /** An import under way: files read, Last.fm pages read, or plays saved, of how many. */
  busy: z
    .object({
      step: z.enum(['files', 'lastfm', 'saving']),
      done: count,
      total: count.nullable(),
    })
    .nullable(),
});
export type HistoryState = z.infer<typeof HistoryStateSchema>;
