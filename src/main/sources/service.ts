// Other import sources read through their APIs (phase-3 §3.5, ADR-190 to ADR-196): a public
// Deezer playlist, the user's Last.fm loved tracks, their ListenBrainz playlists. Each is read
// into an import draft, as a file would be, so matching, review and ghost rows are 3.1 to 3.3's.
// Titles and artists only, never audio (CLAUDE.md hard rules). Last.fm and ListenBrainz use the
// connections the Scrobbling page stored (4.9); nothing new is kept. One read at a time, at most
// one request a second, every one through the net client.
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { FILE_ITEMS_MAX, type ApiFormat } from '../../shared/playlist-import';
import { err, ok, type AppError, type Result } from '../../shared/result';
import { deezerPlaylistId, type ListenBrainzPlaylist } from '../../shared/sources';
import type { RefList } from '../import/sessions';
import type { NetClient } from '../net/client';
import { lovedTracks, type LastfmKey } from '../scrobble/lastfm';
import { playlistSongs, readError, userPlaylists } from '../scrobble/listenbrainz';
import { deezerPlaylist } from './deezer';

/** At most one request a second to any of these services. */
export const SPACING_MS = 1_000;

export interface SourcesDeps {
  http: Pick<NetClient, 'json' | 'request'>;
  /** The Scrobbling page's Last.fm connection, or null (ADR-192). */
  lastfm(): (LastfmKey & { session: string; user: string }) | null;
  /** The Scrobbling page's ListenBrainz connection, or null (ADR-193). */
  listenbrainz(): { token: string; user: string } | null;
  notify(n: EventPayload<'app.notice'>): void;
  /** Lists read become a draft on Import playlists, as a file's would. */
  draft(format: ApiFormat, source: string, lists: RefList[]): void;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

type Done = Result<Record<string, never>>;

export interface Sources {
  /** Reads a public Deezer playlist, by its link or number. */
  deezer(link: string): Promise<Done>;
  /** Reads the connected Last.fm account's loved tracks. */
  lastfmLoved(): Promise<Done>;
  /** The connected ListenBrainz account's playlists, for the picker. */
  listenbrainzPlaylists(): Promise<Result<{ playlists: ListenBrainzPlaylist[] }>>;
  /** Reads the chosen ListenBrainz playlists. */
  listenbrainz(ids: readonly string[]): Promise<Done>;
  /**
   * Runs another reader (history import, 3.7) under the same rules: one read at a time, its
   * requests paced a second apart with every other source's.
   */
  paced<T>(read: (pace: () => Promise<void>) => Promise<Result<T>>): Promise<Result<T>>;
}

export function createSources(deps: SourcesDeps): Sources {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last = -Infinity;
  let busy = false;
  let turn = Promise.resolve();
  /** The last listing's names, for playlists a full read never fetched. */
  const listed = new Map<string, string>();

  /** Every request of every source waits its turn, a second after the one before. */
  function pace(): Promise<void> {
    turn = turn.then(async () => {
      const wait = last + SPACING_MS - now();
      if (wait > 0) await sleep(wait);
      last = now();
    });
    return turn;
  }

  /** Told as a notice too: a read may come from the palette, not the card. */
  function fail(e: AppError): Result<never> {
    deps.notify({ level: 'error', messageKey: e.messageKey });
    return err(e.code, e.messageKey);
  }

  /** One read at a time across the sources. */
  async function paced<T>(
    read: (p: () => Promise<void>) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    if (busy) return fail({ code: 'SOURCE_BUSY', messageKey: 'error.sources.busy' });
    busy = true;
    try {
      return await read(pace);
    } finally {
      busy = false;
    }
  }
  const reading = (read: () => Promise<Done>): Promise<Done> => paced(read);

  return {
    paced,
    deezer: (link) =>
      reading(async () => {
        const id = deezerPlaylistId(link);
        if (id === null)
          return fail({ code: 'SOURCE_DEEZER_LINK', messageKey: 'error.sources.deezerLink' });
        const r = await deezerPlaylist(deps.http, id, pace);
        if (!r.ok) return fail(r.error);
        const { name, owner, items, skipped } = r.value;
        deps.draft('deezer', owner ?? t('sources.deezer.title'), [
          { name, liked: false, items, skipped, ref: `deezer:playlist:${id}` },
        ]);
        return ok({});
      }),

    lastfmLoved: () =>
      reading(async () => {
        const c = deps.lastfm();
        if (!c)
          return fail({
            code: 'SOURCE_NOT_CONNECTED',
            messageKey: 'error.sources.lastfmNotConnected',
          });
        const r = await lovedTracks(deps.http, c, c.session, c.user, pace);
        if (!r.ok) return fail(r.error);
        if (r.value.items.length === 0)
          return fail({ code: 'SOURCE_EMPTY', messageKey: 'error.sources.noLoved' });
        deps.draft('lastfm', c.user, [
          {
            name: t('sources.lastfm.playlist'),
            liked: false,
            ...r.value,
            ref: `lastfm:user:${c.user}:loved`,
          },
        ]);
        return ok({});
      }),

    async listenbrainzPlaylists() {
      // The card shows what went wrong itself; nothing is told as a notice.
      const c = deps.listenbrainz();
      if (!c) return err('SOURCE_NOT_CONNECTED', 'error.sources.listenbrainzNotConnected');
      const r = await userPlaylists(deps.http, c.token, c.user, pace);
      if (r.ok) {
        listed.clear();
        for (const p of r.value) listed.set(p.id, p.name);
        return ok({ playlists: r.value });
      }
      const e = readError(r.error);
      return err(e.code, e.messageKey);
    },

    listenbrainz: (ids) =>
      reading(async () => {
        const c = deps.listenbrainz();
        if (!c)
          return fail({
            code: 'SOURCE_NOT_CONNECTED',
            messageKey: 'error.sources.listenbrainzNotConnected',
          });
        const lists: RefList[] = [];
        const gone: string[] = [];
        const left: string[] = [];
        let room = FILE_ITEMS_MAX;
        for (const id of new Set(ids)) {
          // Once the draft is full, the rest are named, not fetched.
          if (room < 0) {
            left.push(listed.get(id) ?? id);
            continue;
          }
          await pace();
          const r = await playlistSongs(deps.http, c.token, id);
          // Deleted, or private to someone else, since it was listed.
          if (!r.ok && r.error.status === 404) {
            gone.push(id);
            continue;
          }
          if (!r.ok) return fail(readError(r.error));
          room -= r.value.items.length;
          if (room < 0) {
            left.push(r.value.name ?? id);
            continue;
          }
          lists.push({ ...r.value, ref: `listenbrainz:playlist:${id}` });
        }
        if (gone.length > 0)
          deps.notify({
            level: 'warning',
            messageKey: 'notice.sources.gone',
            params: { count: gone.length },
          });
        if (left.length > 0)
          deps.notify({
            level: 'warning',
            messageKey: 'notice.spotify.full',
            params: { count: left.length, names: left.map((n) => `“${n}”`).join(', ') },
          });
        if (lists.length > 0) deps.draft('listenbrainz', c.user, lists);
        return ok({});
      }),
  };
}
