// MusicBrainz enrichment and Cover Art Archive covers (phase-2 §2.4 steps 3–4), off unless the
// import asks for them. Every request goes through the HTTP client, which sends the declared
// User-Agent; MusicBrainz asks for at most one request a second (services.md), so lookups are
// spaced a second apart. A failure of any kind means no enrichment, never a failed download.
import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { COVER_MAX_BYTES, imageMime } from '../../shared/covers';
import type { TrackInfo } from '../../shared/naming';
import { tagText } from '../../shared/sanitize';
import { normalize, similarity } from '../library/text';
import type { NetClient } from '../net/client';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('downloads');

export const RECORDING_SEARCH = 'https://musicbrainz.org/ws/2/recording';
export const caaFront = (releaseId: string): string =>
  `https://coverartarchive.org/release/${releaseId}/front-1200`;
const SPACING_MS = 1000;
/** §2.4 step 3: "similarity ≥ 0.9 and duration within 3 s". */
const MIN_SIMILARITY = 0.9;
const MAX_DELTA_MS = 3000;

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const name = z.string().max(1000);
const count = z.number().int().nonnegative().nullish();
const Credits = z.array(z.object({ name })).max(50).nullish();
/** Items that don't fit are left out, not the whole answer. */
const some =
  <T extends z.ZodType>(item: T) =>
  (xs: unknown[]): z.output<T>[] =>
    xs.flatMap((x) => {
      const r = item.safeParse(x);
      return r.success ? [r.data] : [];
    });

const ReleaseSchema = z.object({
  id: z.string().regex(MBID),
  title: name,
  status: name.nullish(),
  date: name.nullish(),
  /** Media (discs) in the release. */
  count,
  'artist-credit': Credits,
  'release-group': z
    .object({ 'primary-type': name.nullish(), 'secondary-types': z.array(name).nullish() })
    .nullish(),
  /** In a search answer, only the medium that holds the recording. */
  media: z
    .array(z.object({ position: count, 'track-count': count, 'track-offset': count }))
    .max(1000)
    .nullish(),
});
type Release = z.infer<typeof ReleaseSchema>;

const RecordingSchema = z.object({
  id: z.string().regex(MBID),
  title: name,
  length: z.number().nonnegative().nullish(),
  'artist-credit': Credits,
  releases: z
    .array(z.unknown())
    .max(1000)
    .nullish()
    .transform((xs) => some(ReleaseSchema)(xs ?? [])),
});
type Recording = z.infer<typeof RecordingSchema>;

export const SearchSchema = z.object({
  recordings: z.array(z.unknown()).max(100).transform(some(RecordingSchema)),
});

/** A quoted Lucene phrase. */
const phrase = (s: string): string => `"${s.replace(/[\\"]/g, '\\$&')}"`;
const names = (c: { 'artist-credit'?: { name: string }[] | null | undefined }): string[] =>
  (c['artist-credit'] ?? []).map((a) => tagText(a.name, 500)).filter(Boolean);
const yearOf = (date: string | null | undefined): number | null => {
  const y = Number(/^(\d{4})/.exec(date ?? '')?.[1] ?? NaN);
  return Number.isInteger(y) && y >= 1000 ? y : null;
};

/** §2.4 step 3: an official Album first, then singles and EPs, then compilations and the rest. */
function rank(r: Release): number {
  const type = r['release-group']?.['primary-type'];
  const extra = r['release-group']?.['secondary-types'] ?? [];
  const kind =
    type === 'Album' && extra.length === 0 ? 0 : type === 'Single' ? 1 : type === 'EP' ? 2 : 3;
  return (r.status === 'Official' ? 0 : 10) + kind;
}
/** Earliest first; an undated release last. */
const dated = (r: Release): string => r.date || '9999';

export interface Enriched {
  info: TrackInfo;
  /** The release chosen, for its Cover Art Archive front; null when the source's album stays. */
  releaseId: string | null;
}

export interface MusicBrainz {
  /**
   * MusicBrainz's tags for a track that clearly matches one song, else null. Tracks of one
   * `group` (a playlist or album link, a video's chapters) are kept on one release.
   */
  enrich(info: TrackInfo, durationS: number | null, group: string | null): Promise<Enriched | null>;
  /** The release's front cover from the Cover Art Archive (cached for good), or null. */
  cover(releaseId: string): Promise<Uint8Array | null>;
}

export function createMusicBrainz(deps: {
  http: Pick<NetClient, 'json' | 'request'>;
  /** userData/cache/caa */
  cacheDir: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}): MusicBrainz {
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let next = 0;
  /** Waits for this request's turn: one a second, in the order asked. */
  const turn = async (): Promise<void> => {
    const at = Math.max(now(), next);
    next = at + SPACING_MS;
    if (at > now()) await sleep(at - now());
  };
  // ponytail: in memory, so a group that a restart splits may land on two releases; persist it
  // with the job if that is ever seen.
  const locks = new Map<string, string>();

  /** The release to tag from, or undefined to keep the source's album as it is. */
  function choose(
    fits: Recording[],
    info: TrackInfo,
    group: string | null,
  ): { rec: Recording; rel: Release } | undefined {
    const all = fits.flatMap((rec) => rec.releases.map((rel) => ({ rec, rel })));
    const locked = group === null ? undefined : locks.get(group);
    const held = all.find((x) => x.rel.id === locked);
    if (held) return held;
    const album = info.album;
    const pool =
      album === null ? all : all.filter((x) => similarity(x.rel.title, album) >= MIN_SIMILARITY);
    return pool.sort(
      (a, b) => rank(a.rel) - rank(b.rel) || dated(a.rel).localeCompare(dated(b.rel)),
    )[0];
  }

  return {
    async enrich(info, durationS, group) {
      const artist = info.artists[0];
      // The duration is the corroboration §2.4 asks for: without it nothing is accepted.
      if (!artist || durationS === null) return null;
      const query = `recording:${phrase(info.title)} AND artist:${phrase(artist)}`;
      const url = `${RECORDING_SEARCH}?${new URLSearchParams({ query, fmt: 'json', limit: '25' }).toString()}`;
      await turn();
      const r = await deps.http.json(
        // No retries: they would skip the one-a-second turn.
        { url, purpose: 'musicbrainz', timeoutMs: 20_000, retries: 0 },
        SearchSchema,
      );
      if (!r.ok) {
        log.info('MusicBrainz did not answer; tags stay as they are', r.error.code);
        return null;
      }
      const fits = r.value.recordings.filter(
        (rec) =>
          rec.length != null &&
          Math.abs(rec.length - durationS * 1000) <= MAX_DELTA_MS &&
          similarity(rec.title, info.title) >= MIN_SIMILARITY &&
          names(rec).some((a) => info.artists.some((b) => similarity(a, b) >= MIN_SIMILARITY)),
      );
      // One song must clearly lead: every recording that fits names the same title and artists.
      const songs = new Set(
        fits.map((f) => `${normalize(f.title)}\u001f${normalize(names(f).join())}`),
      );
      const first = fits[0];
      if (!first || songs.size > 1) return null;

      const chosen = choose(fits, info, group);
      const rec = chosen?.rec ?? first;
      const out: TrackInfo = {
        ...info,
        title: tagText(rec.title) || info.title,
        artists: names(rec).length > 0 ? names(rec) : info.artists,
      };
      if (!chosen) return { info: out, releaseId: null };
      const { rel } = chosen;
      if (group !== null && !locks.has(group)) locks.set(group, rel.id);
      const medium = rel.media?.[0];
      const offset = medium?.['track-offset'];
      return {
        info: {
          ...out,
          album: info.album ?? (tagText(rel.title) || null),
          albumArtists: info.albumArtists.length > 0 ? info.albumArtists : names(rel),
          year: info.year ?? yearOf(rel.date),
          track: info.track ?? (offset == null ? null : offset + 1),
          trackTotal: medium?.['track-count'] ?? null,
          disc: info.disc ?? medium?.position ?? null,
          discTotal: rel.count ?? null,
        },
        releaseId: rel.id,
      };
    },

    async cover(releaseId) {
      if (!MBID.test(releaseId)) return null;
      const file = join(deps.cacheDir, `${releaseId}.img`);
      const cached = await readFile(file).catch(() => null);
      if (cached && imageMime(cached)) return cached;
      // 404 means the release has no front; the redirects lead to archive.org's data nodes.
      const r = await deps.http.request({
        url: caaFront(releaseId),
        purpose: 'cover-art',
        maxBytes: COVER_MAX_BYTES,
        timeoutMs: 30_000,
      });
      if (!r.ok || !imageMime(r.value.body)) return null;
      try {
        await mkdir(deps.cacheDir, { recursive: true });
        await writeFileAtomic(file, r.value.body);
      } catch (e) {
        log.warn('a Cover Art Archive image could not be cached', e);
      }
      return r.value.body;
    },
  };
}
