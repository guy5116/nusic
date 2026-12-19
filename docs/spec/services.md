# External services and hosts

Every host Nusic or its tools contact is listed here, in the net client's allowlist, and in Network Activity. Adding a host means updating all three.

## 1. Services

| Service | Hosts | Used for | Auth | Politeness | Default |
|---|---|---|---|---|---|
| yt-dlp → YouTube, YouTube Music | `youtube.com`, `music.youtube.com`, `googlevideo.com` and related | Downloads, resolving links, candidate search (YouTube web search, one request each; ADR-012) | None (cookies opt-in per job) | Shared budget of 240 requests/hour; job starts 5–10 s apart; backoff | When the user imports or searches |
| yt-dlp → SoundCloud, Bandcamp, Internet Archive | Their own domains | Downloads | None | Own budget per source | When the user imports |
| SponsorBlock (via yt-dlp) | `sponsor.ajay.app` | Trimming non-music sections | None; sends a hash prefix of the video ID | One call per video | Asked in onboarding (ADR-512); off until answered. Also a switch in the import sheet with this disclosure (ADR-135) |
| Remote thumbnails | `i.ytimg.com`, `lh3.googleusercontent.com`, `i1.sndcdn.com`, `f4.bcbits.com`, `archive.org`, and archive.org's numbered data nodes such as ia801600.us.archive.org (ADR-130) | Preview cards, candidates, fallback cover art | None | 5 MB cap, cached | With imports and search |
| Spotify Web API | `accounts.spotify.com`, `api.spotify.com` | Playlist and library metadata (ADR-180) | The user's own Client ID, PKCE; sign-in in the system browser, back through a one-shot `127.0.0.1` listener (ADR-182) | `Retry-After` (a wait past 30 s pauses every Spotify request, ADR-186); reads only what the user picks, one list at a time; no response cache yet (ADR-183) | Off until connected (ADR-185) |
| MusicBrainz | `musicbrainz.org` | Tag enrichment, ISRC and alias lookup | None | ≤ 1 request/s, identifying User-Agent | Asked in onboarding (ADR-512); off until then, and a switch in the import sheet (ADR-134); the tag editor's auto-tag has its own setting, `tags.autoTag`, off by default (ADR-274) |
| Cover Art Archive | `coverartarchive.org`, `archive.org`, and archive.org's numbered data nodes such as dn710004.ca.archive.org, where its images redirect (ADR-130) | Album art | None | Cache permanently | With MusicBrainz |
| LRCLIB | `lrclib.net` | Lyrics (`/api/get` by title, artist, album and length) for a song without synced lyrics of its own, when the lyrics panel shows it (ADR-283) | None | Identifying User-Agent; one request at a time, ≥ 500 ms apart (LRCLIB asks for 200–500 ms and allows about 90 a minute); `Retry-After` honoured; answers kept in the library database, a miss asked again after 30 days | Asked in onboarding (ADR-512); off until then. The `lyrics.online` setting, also a switch with this disclosure in the lyrics panel (ADR-283) |
| AcoustID | `api.acoustid.org` | Identifying untagged files (fingerprints from ffmpeg's `chromaprint` muxer, ADR-275) | Application key | ≤ 3 requests/s | Off |
| ListenBrainz | `api.listenbrainz.org` | Scrobbling, playlists (the user's own and those made for them, read as JSPF; ADR-193). History import reads the user's export file, never the API (ADR-451) | User token, in the `Authorization: Token` header only; the Scrobbling page links to `listenbrainz.org/settings/` in the user's browser | ≤ 1 request/s; batches of up to 100 listens; offline queue; backoff on failures (ADR-303). Playlists: listed when the Import playlists card shows, read only when picked, one read at a time (ADR-194) | Off until the user connects it on the Scrobbling page (ADR-300) |
| Last.fm | `ws.audioscrobbler.com` | Scrobbling, loved tracks (`user.getLovedTracks`, pages of 1,000; ADR-192), history import (`user.getRecentTracks`, pages of 200, only newer than the last import; ADR-454) | The user's own key and secret; sign-in opens `www.last.fm/api/auth/` in the user's browser, and the Scrobbling page links to `www.last.fm/api/account/create`; Nusic itself never contacts www.last.fm (ADR-301) | Standard scrobble rules; signed POSTs; ≤ 1 request/s; batches of up to 50; offline queue (ADR-303). Loved tracks and scrobbles: read only on the user's click, one read at a time (ADR-194) | Off until the user connects it on the Scrobbling page (ADR-300) |
| Deezer | `api.deezer.com` | Public playlist metadata: title, owner, songs with ISRC (ADR-191) | None; sends only the playlist's number | One read at a time, ≤ 1 request/s, pages of 1,000 songs; no response cache, since every read is a click (ADR-191, ADR-194) | When the user pastes a link on Import playlists |
| GitHub | `github.com`, `api.github.com`, `release-assets.githubusercontent.com` (where release downloads redirect, ADR-090) | Tool downloads and tool update checks (see Tools in phase-2-downloads.md §2.1); app update checks (`api.github.com`, and the release's `latest.yml` or `latest-linux.yml`); app update downloads for AppImage and NSIS installs, through the net client with purpose `update-download` (ADR-521) | None | At most daily; an app update is downloaded once per release | Tools: on consent. Updates: off until turned on in onboarding or Settings (ADR-375, ADR-512); then AppImage and NSIS installs download in the background and install only on Restart to update, or at quit if the user turned that on (ADR-523) |
| gyan.dev ffmpeg builds (Windows, alternative) | `www.gyan.dev` | ffmpeg download and its version check, when chosen in Tools | None | On install or update, at most daily | On consent |
| Discord | Local IPC only (Network Activity names it discord-ipc, ADR-377) | Rich Presence | Public application ID (empty until the maintainer creates it, ADR-360) | — | Off |

Confirm exact hostnames when implementing each integration; tools may contact additional CDN hosts of the same service.

**Linked playlists and followed uploads (phase-3 §3.6, ADR-211, ADR-213).** They add no host. A re-check reads Spotify through the Spotify row's client, or YouTube Music, YouTube or SoundCloud through one yt-dlp resolve under that site's budget (`-I :50` for a channel). Each read is a Network Activity row. Re-checks run only while Nusic runs, one at a time, at most every 6 hours per playlist (daily by default, ±10%). A failed one is tried once more an hour later, then at its interval, and none run in offline mode. Nothing is checked until the user links a playlist or follows a channel.

## 2. Credentials policy

- **Never shipped:** anything with a secret, any cookie, any shared Spotify client ID, the Last.fm API secret.
- **May be shipped in constants:** public client identifiers that a service intends applications to embed, namely the Discord application ID and the AcoustID application key. Record each in DECISIONS.md.
- **User-supplied and stored in `safeStorage`:** Spotify Client ID and tokens, ListenBrainz token, Last.fm key, secret and session.

## 3. Terms to keep in mind

- Spotify's entry tier is for personal, non-commercial use, requires the developer to have Premium, and limits authorized users per app. If Nusic is ever sold, Spotify import must move to a permitted tier or rely on the file adapters.
- MusicBrainz, LRCLIB and AcoustID ask for an identifying User-Agent: `Nusic/<version> (+<repo-url>)`.
- Downloading may conflict with a site's terms depending on content and country; the first-run notice says so (CLAUDE.md hard rules).
