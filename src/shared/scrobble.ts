// Scrobbling to ListenBrainz and Last.fm (phase-4 §4.9, ADR-300 to ADR-305): what is sent, when
// a listen counts, and what the Scrobbling view shows. Credentials never appear here: they stay
// in main's secret store.
import { z } from 'zod';

export const SCROBBLE_SERVICES = ['listenbrainz', 'lastfm'] as const;
export const ScrobbleServiceSchema = z.enum(SCROBBLE_SERVICES);
export type ScrobbleService = z.output<typeof ScrobbleServiceSchema>;

/** Shorter tracks are never scrobbled. */
export const SCROBBLE_MIN_TRACK_MS = 30_000;
/** A listen this long counts whatever the track's length (otherwise half the track). */
export const SCROBBLE_ENOUGH_MS = 240_000;

/**
 * The scrobble rule both services ask for: a track longer than 30 s, listened to for half its
 * length or 4 minutes, whichever comes first. An unknown length never scrobbles.
 */
export const isScrobble = (msListened: number, durationMs: number | null): boolean =>
  durationMs !== null &&
  durationMs > SCROBBLE_MIN_TRACK_MS &&
  msListened >= Math.min(durationMs / 2, SCROBBLE_ENOUGH_MS);

const text = z.string().min(1).max(1000);
/** A MusicBrainz ID. */
export const MBID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** One queued scrobble (`scrobble_queue.payload_json`), fixed when the listen ended. */
export const ScrobbleSchema = z.object({
  /** When the listen started, epoch ms. */
  at: z.number().int().positive(),
  title: text,
  artist: text,
  album: text.nullable(),
  albumArtist: text.nullable(),
  durationMs: z.number().int().positive(),
  trackNo: z.number().int().positive().nullable(),
  /** MusicBrainz recording ID. */
  mbid: z.string().regex(MBID).nullable(),
  isrc: z.string().max(20).nullable(),
});
export type Scrobble = z.output<typeof ScrobbleSchema>;

/** What the Scrobbling view shows for a service. */
export const ScrobbleStateSchema = z.object({
  service: ScrobbleServiceSchema,
  /**
   * `off`: no credentials; `waiting`: Last.fm sign-in open in the browser; `connected`;
   * `rejected`: the service refused the stored credentials, so nothing is sent until the user
   * connects again.
   */
  state: z.enum(['off', 'waiting', 'connected', 'rejected']),
  /** The account's name as the service reported it. */
  user: z.string().max(200).nullable(),
  /** Scrobbles waiting to be sent. */
  pending: z.number().int().nonnegative(),
  /** Why the last send failed; null after a success. */
  problem: z.enum(['unreachable', 'rateLimited']).nullable(),
});
export type ScrobbleState = z.output<typeof ScrobbleStateSchema>;

export const ScrobbleStatusSchema = z.object({
  services: z.array(ScrobbleStateSchema).length(SCROBBLE_SERVICES.length),
  /** The secret store only obfuscates (Linux `basic_text`): the connect screen warns (security.md §5). */
  weakStorage: z.boolean(),
  /** Saved sign-ins can't be read this launch, so nothing new is saved (ADR-582). */
  secretsUnreadable: z.boolean(),
});
export type ScrobbleStatus = z.output<typeof ScrobbleStatusSchema>;

/** A ListenBrainz user token is a UUID; Last.fm's API key and secret are 32 hex digits. */
const hex32 = z.string().regex(/^[0-9a-f]{32}$/i);
export const SignInSchema = z.discriminatedUnion('service', [
  z.object({ service: z.literal('listenbrainz'), token: z.string().trim().min(8).max(100) }),
  z.object({ service: z.literal('lastfm'), apiKey: hex32, secret: hex32 }),
]);
export type SignIn = z.output<typeof SignInSchema>;
