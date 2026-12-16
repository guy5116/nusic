// The host registry (services.md §1). The net client contacts only the hosts of the service a
// request declares; a host is matched exactly, never by suffix. Adding a host means updating
// services.md, this list and Network Activity (services.test.ts checks the first two agree).

export const NET_SERVICES = {
  thumbnails: {
    hosts: [
      'i.ytimg.com',
      'lh3.googleusercontent.com',
      'i1.sndcdn.com',
      'f4.bcbits.com',
      'archive.org',
    ],
    purposes: ['thumbnail'],
  },
  spotify: { hosts: ['accounts.spotify.com', 'api.spotify.com'], purposes: ['spotify'] },
  musicbrainz: { hosts: ['musicbrainz.org'], purposes: ['musicbrainz'] },
  coverArtArchive: { hosts: ['coverartarchive.org', 'archive.org'], purposes: ['cover-art'] },
  lrclib: { hosts: ['lrclib.net'], purposes: ['lyrics'] },
  acoustid: { hosts: ['api.acoustid.org'], purposes: ['acoustid'] },
  listenbrainz: { hosts: ['api.listenbrainz.org'], purposes: ['listenbrainz'] },
  lastfm: { hosts: ['ws.audioscrobbler.com'], purposes: ['lastfm'] },
  deezer: { hosts: ['api.deezer.com'], purposes: ['deezer'] },
  // Release downloads on github.com redirect to release-assets.githubusercontent.com (checked
  // 2026-12-16 for yt-dlp, Deno and FFmpeg-Builds assets, old and new; ADR-090).
  github: {
    hosts: ['github.com', 'api.github.com', 'release-assets.githubusercontent.com'],
    purposes: ['tool-download', 'update-check'],
  },
  // The alternative Windows ffmpeg builds (phase-2 §2.1).
  gyan: { hosts: ['www.gyan.dev'], purposes: ['tool-download', 'update-check'] },
} as const;

export type NetService = keyof typeof NET_SERVICES;
export type Purpose = (typeof NET_SERVICES)[NetService]['purposes'][number];

/** The service a request to `host` for `purpose` belongs to, or null when it is not allowed. */
export function serviceFor(host: string, purpose: Purpose): NetService | null {
  const hit = Object.entries(NET_SERVICES).find(
    ([, s]) =>
      (s.purposes as readonly string[]).includes(purpose) &&
      (s.hosts as readonly string[]).includes(host),
  );
  return hit ? (hit[0] as NetService) : null;
}

/**
 * Sites yt-dlp downloads from that run without an extra prompt (security.md §4). A host matches
 * a domain or any subdomain of it; the first match wins, so YouTube Music comes before YouTube.
 * Everything else is "Other (experimental)".
 */
export const EXTRACTORS = [
  { id: 'youtube-music', domains: ['music.youtube.com'] },
  { id: 'youtube', domains: ['youtube.com', 'youtu.be'] },
  { id: 'soundcloud', domains: ['soundcloud.com'] },
  { id: 'bandcamp', domains: ['bandcamp.com'] },
  { id: 'internet-archive', domains: ['archive.org'] },
] as const;

export type Source = (typeof EXTRACTORS)[number]['id'] | 'other';

export function sourceOf(host: string): Source {
  for (const x of EXTRACTORS)
    if (x.domains.some((d) => host === d || host.endsWith(`.${d}`))) return x.id;
  return 'other';
}
