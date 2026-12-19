// Integrations (phase-5 §5.6): Discord Rich Presence, track-change notifications and the
// now-playing file. Each is off until the user turns it on, and `INTEGRATIONS` is the one list
// the privacy dashboard (5.7) reads: its name, what it sends (the setting's description, the
// same words the user read when turning it on) and its setting, which says whether it is on.
import { z } from 'zod';
import { DISCORD_APP_ID } from './constants';
import { settingById, type SettingId } from './settings';

export interface Integration {
  readonly id: string;
  readonly nameKey: string;
  /** What it sends and where: the setting's description. */
  readonly sendsKey: string;
  /** On while this boolean setting is. */
  readonly setting: SettingId;
}

export const INTEGRATIONS = [
  {
    id: 'discord',
    nameKey: 'integrations.discord',
    sendsKey: 'set.discord.desc',
    setting: 'integrations.discord',
  },
  {
    id: 'notifications',
    nameKey: 'integrations.notifications',
    sendsKey: 'set.trackNotifications.desc',
    setting: 'integrations.notifications',
  },
  {
    id: 'nowPlayingFile',
    nameKey: 'integrations.nowPlayingFile',
    sendsKey: 'set.nowPlayingFile.desc',
    setting: 'integrations.nowPlayingFile',
  },
] as const satisfies readonly Integration[];

export type IntegrationId = (typeof INTEGRATIONS)[number]['id'];

/** userData/privacy.json: when each integration last connected or sent anything (ADR-377). */
export const LastUsedSchema = z.partialRecord(
  z.enum(INTEGRATIONS.map((i) => i.id) as [IntegrationId, ...IntegrationId[]]),
  z.number().int().nonnegative(),
);

/** Discord needs the public application ID the maintainer creates (ADR-360). */
export const discordAvailable = (): boolean => DISCORD_APP_ID !== '';

/** Each integration, whether it can run in this build, and whether it is on. */
export function integrationStates(
  get: (id: SettingId) => unknown,
): ((typeof INTEGRATIONS)[number] & { available: boolean; on: boolean })[] {
  return INTEGRATIONS.map((i) => {
    const available = i.id !== 'discord' || discordAvailable();
    return { ...i, available, on: available && get(i.setting) === true };
  });
}

/**
 * The network services the privacy dashboard lists after the integrations (§5.7, ADR-544). One
 * with a switch is named and described by that setting's own words, which Settings and
 * onboarding's privacy step show too; Spotify and the LAN remote, which have no switch, by their
 * pages'. `purposes` (and `host`, where yt-dlp's runs share a purpose) pick its rows in Network
 * Activity; the update check and the remote keep times of their own, which main reads.
 */
interface NetworkService {
  readonly id: string;
  readonly setting?: SettingId;
  readonly page?: { readonly nameKey: string; readonly sendsKey: string; readonly view: string };
  readonly purposes: readonly string[];
  readonly host?: string;
}

export const NETWORK_SERVICES = [
  { id: 'musicbrainz', setting: 'downloads.musicbrainz', purposes: ['musicbrainz', 'cover-art'] },
  { id: 'lrclib', setting: 'lyrics.online', purposes: ['lyrics'] },
  // yt-dlp asks SponsorBlock; its row has SponsorBlock's host (downloads/ytdlp.ts).
  {
    id: 'sponsorblock',
    setting: 'downloads.sponsorblock',
    purposes: ['yt-dlp'],
    host: 'sponsor.ajay.app',
  },
  // YouTube searches: an import's, and Find music's (downloads/service.ts searchNow).
  { id: 'search', setting: 'import.search', purposes: ['yt-dlp-search'] },
  { id: 'listenbrainz', setting: 'scrobble.listenbrainz', purposes: ['listenbrainz'] },
  { id: 'lastfm', setting: 'scrobble.lastfm', purposes: ['lastfm'] },
  {
    id: 'spotify',
    page: { nameKey: 'spotify.title', sendsKey: 'spotify.sends', view: 'imports' },
    purposes: ['spotify'],
  },
  {
    id: 'deezer',
    page: { nameKey: 'sources.deezer.title', sendsKey: 'sources.deezer.sends', view: 'imports' },
    purposes: ['deezer'],
  },
  { id: 'acoustid', setting: 'tags.autoTag', purposes: ['acoustid'] },
  // Downloads only: tool update checks share the check's purpose and host; main adds the last try.
  { id: 'updates', setting: 'updates.check', purposes: ['update-download'] },
  {
    id: 'remote',
    page: { nameKey: 'remote.title', sendsKey: 'remote.intro', view: 'remote' },
    purposes: [],
  },
] as const satisfies readonly NetworkService[];

/** A service's name, what it sends, and where the user changes it. */
export function serviceText(s: NetworkService): {
  nameKey: string;
  sendsKey: string;
  view: string;
} {
  if (s.page) return s.page;
  const def = s.setting === undefined ? undefined : settingById.get(s.setting);
  return {
    nameKey: def?.labelKey ?? s.id,
    sendsKey: def?.descriptionKey ?? s.id,
    view: `settings/${(s.setting ?? '').replaceAll('.', '/')}`,
  };
}

export const NOW_PLAYING_JSON = 'now-playing.json';
export const NOW_PLAYING_COVER = 'cover.jpg';

/**
 * now-playing.json, for OBS overlays, status bars and widgets (ADR-364). Written whenever the
 * song, play/pause or the position (a seek) changes; between writes a playing song's position
 * moves with the clock from `updatedAt`. No file paths.
 */
export const NowPlayingFileSchema = z
  .object({
    /** This format; a change that breaks readers raises it. */
    version: z.literal(1),
    state: z.enum(['playing', 'paused', 'stopped']),
    title: z.string().nullable(),
    artist: z.string().nullable(),
    album: z.string().nullable(),
    /** Seconds; 0 when unknown. */
    duration: z.number().nonnegative(),
    /** Seconds into the song at `updatedAt`. */
    position: z.number().nonnegative(),
    /** Epoch milliseconds (UTC) of this write. */
    updatedAt: z.number().int().nonnegative(),
    /** cover.jpg beside this file is this song's cover; false: the song has none (cover.jpg is removed). */
    cover: z.boolean(),
  })
  .strict();
export type NowPlayingFile = z.output<typeof NowPlayingFileSchema>;
