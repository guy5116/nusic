# Phase 3 — Smart import and matching

**Goal:** bring playlists from services Nusic cannot download from (Spotify above all) into the local library, accurately.

Read with: matching.md, services.md, data-model.md (downloads and imports), security.md §4–§5.

## 3.1 Import sessions and file adapters

- An adapter is `detect(input) → resolve() → ImportItem[]`. Sessions and items persist; an interrupted import resumes where it stopped.
- File and text adapters first, because they need no accounts and make CI possible:
  - CSV (playlist exporters), with column auto-detection and a manual mapping screen
  - Spotify account data export (JSON playlists and library)
  - M3U/M3U8, XSPF, JSPF
  - Plain text, one "Artist - Title" per line
- Playlist files are matched against library tracks only. Paths or URLs inside them are never opened or fetched (security.md threat 19).
- Imported playlists become local playlists in the original order. Unmatched entries stay as greyed **ghost rows**, so a playlist is visibly incomplete instead of silently shorter.

## 3.2 Matching engine

Implement matching.md in full: normalization, queries (ISRC first), candidate fetch (ADR-012), scoring with renormalized weights, the corroboration rule, classification, and caching.

- Check the local library before searching. "Already owned" items need no download, which also makes Nusic useful for reconciling a playlist against an existing collection.
- Searches count against the Phase 2 rate budget.
- **Golden set** (testing.md §6): build the record and eval scripts, record candidates for the maintainer's sample playlists, and produce draft labels. Only human-labeled items count toward the exit criterion.

## 3.3 Review queue

- Source and candidates side by side with the score breakdown ("duration +2 s ✓", "song result ✓", "bracket says live ✗").
- Keyboard flow: 1–5 pick, S skip, N next, Enter accept, P preview.
- Preview plays 15 seconds through the preview deck (fetched with `--download-sections` into a temporary cache).
- **Local adaptive trust:** accept and reject decisions update `channel_trust`; channels the user keeps rejecting lose score. Nothing leaves the machine.
- Bulk actions: accept all above a chosen score, skip all not found.

## 3.4 Spotify

- The user creates their own app in the Spotify Developer Dashboard; onboarding walks through it and validates the pasted Client ID. No client secret (PKCE).
- The developer account needs Spotify Premium, the app is limited to a handful of authorized users, and the tier is non-commercial. Users without Premium use the file adapters from 3.1; say this up front.
- **Redirect:** register `http://127.0.0.1:8000/callback` in the dashboard (it requires a port, and rejects `localhost`). With PKCE, Spotify accepts any loopback port at request time as long as the path matches, so Nusic binds a random free port.
- The callback listener binds to `127.0.0.1` only, lives at most 5 minutes, accepts one request with a matching `state`, then closes.
- Open the authorize URL in the system browser. Never an embedded window.
- Scopes: `playlist-read-private`, `playlist-read-collaborative`; `user-library-read` only when Liked Songs is imported.
- Tokens in `safeStorage`. Refresh tokens can expire: on `invalid_grant`, prompt to reconnect; never loop.
- Honor `Retry-After` on 429.
- **Spotify-owned playlists** (editorial and algorithmic ones such as Discover Weekly) are not readable by apps on this tier. Detect the failure and explain the workaround: copy the tracks into a playlist of your own, then import that.
- Record the exact endpoints and fields used in DECISIONS.md, checked against the current Personal-tier reference. Do not assume ISRC is available; treat it as optional.

## 3.5 Other sources

| Source | How |
|---|---|
| YouTube Music playlists and albums | yt-dlp directly; no matching needed |
| Apple Music / iTunes | Library XML export or CSV |
| Deezer | Public playlist API without auth (verify it is still open) |
| Last.fm loved tracks | The user's own API key |
| ListenBrainz | JSPF playlists with the user's token |

## 3.6 Linked playlists, subscriptions, provenance

- Any imported playlist from Spotify, YouTube Music or SoundCloud can be linked: re-checked on a schedule (default daily, minimum 6 hours, jittered) while Nusic is running, with a diff of added, removed and reordered items and optional auto-download of additions.
- Upstream removals never delete files; they update the playlist, with a snapshot for undo.
- **Exclusions:** sync and the duplicate guard both consult `excluded_sources`, so a track the user deleted with "don't download again" stays gone and shows as an `excluded` ghost.
- Follow a YouTube channel's or SoundCloud artist's uploads (opt-in; duration filters skip non-music).
- **Provenance panel** on any downloaded track: source URL, originating import, match score, tool version, date. Actions: Find better source, Re-download, Open source.

## 3.7 Listening-history import

- Import Spotify's extended streaming history (from the account data export), Last.fm scrobbles and ListenBrainz listens into `plays` with the matching `source` value. Check field names against a real export before writing the parser.
- Match to library tracks by known source IDs first, then normalized artist and title. Unmatched plays keep a `track_snapshot_json` and attach automatically when that track is added later.
- Imported plays feed stats and Rewind (Phases 4 and 7) but are labeled as imported and can be removed as a batch.

## Exit criteria

- [ ] `[auto]` A 200-track CSV fixture imports end to end against recorded candidates: items classified, playlist created in order, ghosts for misses.
- [ ] `[auto]` Matcher unit tests cover the renormalization, corroboration and bracket-only variant rules, including the trap titles listed in matching.md.
- [ ] `[auto]` On the human-labeled golden set (≥ 150 items), auto-accept precision ≥ 98% and the correct source appears in auto or review for ≥ 95% of items that have one.
- [ ] `[auto]` Linked-playlist diff and resync work against recorded fixtures; an excluded source is not re-downloaded.
- [ ] `[auto]` Interrupted sessions resume exactly where they stopped.
- [ ] `[auto]` The OAuth listener rejects a wrong `state`, a second request, and anything after timeout.
- [ ] `[local]` Golden-set candidates recorded and draft labels generated.
- [ ] `[manual]` **gate** The maintainer has labeled the golden set.
- [ ] `[manual]` Live Spotify connect, import of a private playlist, and reconnect after token removal all work.
