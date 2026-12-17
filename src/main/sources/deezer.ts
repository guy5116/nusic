// Deezer's public API (phase-3 §3.5, ADR-191): a public playlist's title and songs, no sign-in,
// metadata only (CLAUDE.md hard rules). developers.deezer.com shows its reference only after a
// login, so this follows the live API as read on 2026-12-17: `GET /playlist/{id}` and
// `GET /playlist/{id}/tracks?index&limit`. Errors come back with status 200 as
// `{"error": {"code"}}`: 800 is "no data" (no such playlist, or a private one), 4 the quota.
import { z } from 'zod';
import { ITEMS_MAX, PAGES_MAX, type ImportItem } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { tagText } from '../../shared/sanitize';
import { isrcOf } from '../import/formats';
import type { NetClient, NetError } from '../net/client';

export const DEEZER_API = 'https://api.deezer.com';
/** Songs asked per page; the API answered 100 of 100 to `limit=1000` on 2026-12-17. */
export const DEEZER_PAGE = 1000;

const ErrorSchema = z.object({ error: z.object({ code: z.number().int().optional() }) });
const name = z.object({ name: z.string().optional() }).nullable().optional();
const PlaylistSchema = z.object({ title: z.string().optional(), creator: name });
const TrackSchema = z.object({
  type: z.string().optional(),
  title: z.string().optional(),
  duration: z.number().optional(),
  isrc: z.string().optional(),
  artist: name,
  album: z.object({ title: z.string().optional() }).nullable().optional(),
});
const TracksSchema = z.object({
  data: z.array(TrackSchema.nullable().catch(null)),
  total: z.number().int().nonnegative().optional(),
});

/** A song as an import entry; null for anything else (a podcast episode) or no title. */
function toItem(t: z.output<typeof TrackSchema> | null): ImportItem | null {
  const title = tagText(t?.title ?? '');
  if (!t || !title || (t.type !== undefined && t.type !== 'track')) return null;
  const artist = tagText(t.artist?.name ?? '');
  const s = t.duration ?? 0;
  return {
    title,
    artists: artist ? [artist] : [],
    album: tagText(t.album?.title ?? '') || null,
    durationMs: s > 0 && s < 86_400 ? Math.round(s * 1000) : null,
    isrc: isrcOf(t.isrc),
    mbid: null,
    location: null,
  };
}

function netError(e: NetError): Result<never> {
  if (e.code === 'NET_OFFLINE') return err(e.code, e.messageKey);
  if (e.code === 'NET_RATE_LIMITED') return err('SOURCE_SLOW', 'error.sources.deezerSlow');
  if (e.status === 404) return err('SOURCE_DEEZER_MISSING', 'error.sources.deezerMissing');
  return err('SOURCE_UNREACHABLE', 'error.sources.deezerUnreachable');
}

export interface DeezerPlaylist {
  name: string;
  owner: string | null;
  items: ImportItem[];
  skipped: number;
}

/** A public playlist and its songs in order, up to ITEMS_MAX; `pace` runs before each request. */
export async function deezerPlaylist(
  http: Pick<NetClient, 'json'>,
  id: string,
  pace: () => Promise<void>,
): Promise<Result<DeezerPlaylist>> {
  async function get<S extends z.ZodType>(path: string, schema: S): Promise<Result<z.output<S>>> {
    await pace();
    const r = await http.json({ url: `${DEEZER_API}${path}`, purpose: 'deezer' }, z.unknown());
    if (!r.ok) return netError(r.error);
    const e = ErrorSchema.safeParse(r.value);
    if (e.success)
      return e.data.error.code === 800
        ? err('SOURCE_DEEZER_MISSING', 'error.sources.deezerMissing')
        : e.data.error.code === 4
          ? err('SOURCE_SLOW', 'error.sources.deezerSlow')
          : err('SOURCE_UNREACHABLE', 'error.sources.deezerUnreachable');
    const p = schema.safeParse(r.value);
    return p.success ? ok(p.data) : err('NET_BAD_BODY', 'error.net.badBody');
  }
  if (!/^\d{1,20}$/u.test(id)) return err('SOURCE_DEEZER_LINK', 'error.sources.deezerLink');
  const head = await get(`/playlist/${id}`, PlaylistSchema);
  if (!head.ok) return head;
  const items: ImportItem[] = [];
  let skipped = 0;
  for (let index = 0, n = 0; items.length < ITEMS_MAX && n < PAGES_MAX; n++) {
    const page = await get(
      `/playlist/${id}/tracks?index=${String(index)}&limit=${String(DEEZER_PAGE)}`,
      TracksSchema,
    );
    if (!page.ok) return page;
    const { data, total } = page.value;
    if (data.length === 0) break;
    for (const t of data) {
      const i = toItem(t);
      if (i) items.push(i);
      else skipped++;
    }
    index += data.length;
    if (total !== undefined && index >= total) break;
  }
  return ok({
    name: tagText(head.value.title ?? '') || id,
    owner: tagText(head.value.creator?.name ?? '', 200) || null,
    items: items.slice(0, ITEMS_MAX),
    skipped: skipped + Math.max(0, items.length - ITEMS_MAX),
  });
}
