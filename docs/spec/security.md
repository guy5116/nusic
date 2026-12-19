# Security and safety

These rules are not negotiable. If one blocks a task, record a blocker in `docs/STATUS.md`.

## 1. Threat model

| # | Threat | Example | Controls |
|---|---|---|---|
| 1 | Hostile metadata → renderer XSS | Title `<img src=x onerror=…>` | React text rendering only; lint bans `dangerouslySetInnerHTML` and `innerHTML`; lyrics and descriptions are plain text; strict CSP; sandboxed renderers |
| 2 | Argument injection into tools | URL `--exec=…` | `spawn` with arg arrays, `shell: false`; URLs parsed with `new URL`, http(s) only; the one non-URL target is candidate search's `ytsearch10:<query>`, a fixed prefix after `--` with the query sanitized per ytdlp-runner.md §1; `--` before every target; `--ignore-config`; `--no-plugin-dirs`; options are typed toggles, never free text |
| 3 | Path traversal, filename spoofing | `../../.bashrc`, `CON.mp3`, RTL override | Nusic builds every path (naming.md); yt-dlp writes ID-based names only, including chapter and thumbnail files; realpath containment |
| 4 | Malicious media or image files | Crafted tags, crafted PNG | Tags parsed and written in utility processes; images decoded only in sandboxed renderers (tasks window), never `nativeImage` in main; audio decoded by Chromium's sandbox |
| 5 | ffmpeg protocol abuse | A playlist file posing as audio makes ffmpeg read local files or call the network | Magic-byte check before analysis; every ffmpeg/ffprobe call passes `-protocol_whitelist file,pipe` and an explicit input format where known; ffmpeg also gets `-nostdin`, and ffprobe, which has no such option, runs with stdin closed (ADR-482) |
| 6 | Tampered managed binaries | Compromised mirror | HTTPS from pinned hosts; checksum and, where published, signature verification; recorded hash rechecked at launch for app-managed binaries; a managed tool tree (unpacked yt-dlp) verified in full against its manifest (every file's size and hash, no extra files) before the tool's first spawn in each session (ADR-029); rollback |
| 7 | npm supply chain | Malicious postinstall | Lockfile; `npm ci --ignore-scripts` plus explicit installs; `npm audit signatures`; few dependencies |
| 8 | Renderer compromise → filesystem | Exploited renderer reads `~/.ssh` | `contextIsolation`, `sandbox`, no Node; narrow validated IPC; `nusic-media://` serves only known files inside roots |
| 9 | SSRF and local-network probing | Import URL `http://192.168.1.1/…`, or a deep link that makes Nusic fetch | Import URLs resolving to loopback, private, link-local or CGNAT addresses are refused unless "allow local network sources" is on; deep links and clipboard never trigger network I/O before the user confirms |
| 10 | Deep-link and argv abuse | Website fires `nusic://import?url=…` repeatedly, or smuggles flags | Protocol client registered with a trailing `--`; when argv contains a `nusic://` URL, ignore every other argument; confirmation sheet; rate limit |
| 11 | LAN remote abuse | Someone on shared Wi-Fi controls playback | Off by default; token pairing; per-device revoke; rate limits; no paths or audio served; auto-off; plain-HTTP warning (§6) |
| 12 | Credential leak | Tokens in logs | `safeStorage` with backend check (platform-notes.md); log redaction; secrets never in URLs, logs or reports |
| 13 | Privacy leaks | A service learns listening habits | Opt-in integrations; Network Activity; no telemetry; tool update checks disabled in child env |
| 14 | Theme abuse | Pack with zip-slip, tracking `url()`, or CSS that hides a warning | Data-only themes; schema and size limits; no `@import`; CSP blocks remote loads; security prompts are immune to user CSS (§7); safe mode |
| 15 | Visualizer preset code | Malicious Milkdrop preset | Butterchurn only inside the `nusic-viz://` frame: own CSP, no preload, no IPC |
| 16 | Data loss | Bad bulk rename or tag write | Previews; undo log; OS trash; atomic writes; WAL; backups; watched roots never reorganized without explicit action |
| 17 | Resource exhaustion | 5,000-item import, live stream, zip bomb | Concurrency caps; rate budget; disk-space floor; per-stage timeouts; live streams rejected; archive and image dimension limits |
| 18 | Account or IP penalties | Bot checks; flagged account when using cookies | Hourly rate budget; backoff; cookies off by default with a warning; browser cookies never stored |
| 19 | Playlist-file path abuse | M3U entry `/etc/passwd` or a URL | Imported playlist entries are only matched against known library tracks; they never add arbitrary paths or fetch URLs. Files are parsed in the parser utility; XML with a DOCTYPE or entity declaration is refused (ADR-150) |
| 20 | Update tampering | Fake app update | Downloads only over HTTPS through the net client from the release; the SHA-512 in the release's metadata is checked before install (what that proves for unsigned builds: ADR-522); never an older version; installs only on the user's action; package-manager installs never self-update |
| 21 | Classic skin file | Hostile `.wsz`: zip bomb, links, crafted bitmaps, CSS in its text files | Main reads it once, capped, checks the zip without unpacking and keeps a copy named by its hash (ADR-496); Webamp unpacks and decodes it only in the `nusic-viz://skin` frame: own origin and process, own CSP without `'unsafe-eval'`, no preload, no IPC, zod-checked messages (ADR-495) |

## 2. Electron hardening

Every `BrowserWindow`:

```ts
webPreferences: {
  contextIsolation: true, sandbox: true,
  nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
  webSecurity: true, allowRunningInsecureContent: false,
  experimentalFeatures: false, webviewTag: false, spellcheck: false,
  preload: /* this window's minimal preload, bundled as one CommonJS file */,
}
```

- `app.enableSandbox()` before `ready`. No `@electron/remote`.
- Started with `--no-sandbox` (which an AppImage's AppRun adds by itself), Nusic shows a native error and quits before any window (ADR-583).
- **Navigation:** `will-navigate` and `will-redirect` are prevented unless the target origin is in `allowedOrigins()`. `setWindowOpenHandler` denies; validated http(s) links open with `shell.openExternal`. `will-attach-webview` is prevented.
- **Permissions:** `setPermissionRequestHandler` and `setPermissionCheckHandler` deny by default; `setDevicePermissionHandler` returns `false`. The allowlist is per window and also requires an origin in `allowedOrigins()` (ADR-011): the engine passes only the `speaker-selection` **check**, which lists output devices with labels and allows `setSinkId` without exposing microphones; the UI passes only the `local-fonts` **check** for the font picker. No window is granted any permission **request**, and `media` is never allowed, so `getUserMedia` always fails and nothing can open the microphone or camera.
- `shell.openExternal` only for parsed `https:`, `http:` and `mailto:` URLs. `shell.openPath` and `shell.showItemInFolder` only for paths inside library roots.

### Content Security Policy, per window

Sent as a header by the `nusic-app://` handler. Dev builds may add the Vite dev origin and its websocket, nothing else.

| Window | Policy |
|---|---|
| UI, mini | `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' nusic-media: data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; frame-src nusic-viz:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| Engine | `default-src 'none'; script-src 'self'; connect-src 'self' nusic-media:; media-src nusic-media: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| Tasks | `default-src 'none'; script-src 'self'; img-src nusic-media: data: blob:; font-src 'self'; connect-src 'self' nusic-media:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'` (`font-src`: the bundled faces Rewind's cards are drawn in, ADR-515) |
| Viz frame (`nusic-viz://viz`) | `default-src 'none'; script-src 'self' 'unsafe-eval'; style-src 'self'; img-src 'self' data: blob:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <allowedOrigins()>` (ADR-477) |
| Classic-skin frame (`nusic-viz://skin`) | `default-src 'none'; script-src 'self'; style-src 'self'; img-src data: blob:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors <allowedOrigins()>` (ADR-495) |

Notes:

- The engine needs `connect-src nusic-media:` because BufferDecks `fetch` audio. The UI does not get it.
- All audio plays in the engine, so the UI has `media-src 'none'`.
- React and Motion set styles through CSSOM, which `style-src` does not block. If a library injects `<style>` tags, replace it or pass a nonce; `'unsafe-inline'` needs an ADR. Webamp's `<style>` tags are refused, and the skin frame applies their text as constructed stylesheets (ADR-495).
- `'unsafe-eval'` exists only in the viz frame.

### Fuses, by build flavor

Flipped with `@electron/fuses` in electron-builder's `afterPack`. `npm run fuses:check` asserts this matrix on built artifacts.

| Fuse | release | e2e |
|---|---|---|
| `RunAsNode` | off | off |
| `EnableNodeOptionsEnvironmentVariable` | off | off |
| `EnableNodeCliInspectArguments` | off | **on** (Playwright attaches through it) |
| `EnableCookieEncryption` | on | on |
| `OnlyLoadAppFromAsar` | on | on |
| `EnableEmbeddedAsarIntegrityValidation` | on | on |
| `GrantFileProtocolExtraPrivileges` | off | off |

- The e2e flavor is never published. Its artifacts carry an `-e2e` suffix, and CI fails if a release artifact has the inspect fuse on.
- ASAR integrity is enforced on Windows and macOS only. Electron does not implement it on Linux; do not claim it there.
- Native modules (better-sqlite3) go in `asarUnpack`.

## 3. Child processes

- Spawn only managed or user-approved binaries, by absolute path, with arg arrays and `shell: false`, `windowsHide: true`.
- **Exception: app updates (ADR-523).** electron-updater, in main, runs the downloaded update only after its SHA-512 is checked and only on the user's action: the NSIS installer by absolute path; for an AppImage, `mv` (found with `PATH` set to `/usr/bin:/bin` for the call) and the new file by absolute path. It replaces the AppImage the user runs, outside `userData`. Nothing else runs: electron-updater's fallbacks when the installer won't start (`elevate.exe`, `shell.openPath` on the installer) are refused, and the failure is reported (ADR-542).
- Only `src/main/tools` and the downloads runner may import `child_process` (lint rule). The analyzer utility process starts ffmpeg and ffprobe through that same runner, with the tool path main resolved and checked (ADR-535).
- Scrubbed environment (ytdlp-runner.md §2): app-owned home and config directories so user configs and plugins never load; no secrets; tool update checks disabled.
- `cwd` is the job's staging directory. A run with no job (analysis, chapters, fingerprints, device sync, version checks) uses `userData/toolhome/tmp` (`toolScratch`), and the Doctor and the fallback transcode their own folders under `userData`; never a library folder (ADR-464).
- Stage-aware timeouts and process-tree kill on cancel (POSIX: own process group, signal `-pid`; Windows: `taskkill /T /F`).
- **Integrity:** binaries Nusic installed are pinned by SHA-256 and refused if the hash changes unexpectedly. A tool installed as a tree (the unpacked yt-dlp build, ADR-012) is pinned by a manifest of every file's relative path, size and SHA-256. Before the tool's first spawn in each app session, the whole tree is verified off the main thread: every listed file matches, and no unlisted file exists. A mismatch refuses to run the tool and offers a reinstall (ADR-029). System-provided binaries (for example from pacman) are not hash-pinned; accept them only if the file and its directory are not writable by the current user, and record their version.

## 4. Network policy

- `src/main/net` is the only HTTP client in main. Each integration declares its hosts (services.md). Renderers have `connect-src 'self'`.
- CSP does not cover WebRTC, so every webContents has UDP off (`disable_non_proxied_udp`) and the windows' session has a proxy that refuses every connection, loopback included (ADR-531). Renderers reach no host.
- HTTPS only, except the `127.0.0.1` OAuth callback listener and the LAN remote. Timeouts, jittered backoff, response-size caps, honest User-Agent `Nusic/<version> (+<repo-url>)`.
- Child-process traffic (yt-dlp, Deno) does not pass through the client; log each invocation in Network Activity with tool and target host. electron-updater's requests do go through the client (ADR-521).
- **Offline mode** disables all egress, including download jobs and update checks.
- **Import URL screening:** scheme must be http or https; resolve the host and refuse loopback, private (RFC 1918, ULA), link-local, CGNAT and multicast addresses unless the user enabled local sources. Known extractors (services.md) run without extra prompts; anything else is "Other (experimental)" and needs a per-URL confirmation.
- **No network before consent:** a URL arriving by deep link, clipboard or drag-and-drop is only displayed. Resolving it (which contacts the site) happens after the user confirms in the import sheet.

## 5. Secrets

- Tokens live in a `safeStorage`-encrypted file, never in settings or logs.
- On Linux, check `safeStorage.getSelectedStorageBackend()`. If it is `basic_text`, warn in Diagnostics and in the integration's connect screen (platform-notes.md explains how Nusic selects a real keyring on bare compositors).
- The redacting logger strips tokens, cookies, `Authorization` headers and the home directory. A log-scan test greps for token patterns.

## 6. LAN remote (Phase 5)

- Off by default. Binds to one user-chosen interface. Auto-disables after N hours (default 8). A banner shows in the app while it runs.
- **Plain HTTP.** Traffic, including the token, is readable by anyone who can sniff that network. Say so in the enable dialog and on the pairing screen, and warn when the OS reports a public network.
- Pairing: a QR code carries the URL with a 128-bit token in the **fragment** (`#t=…`), so it never appears in request lines or logs. The page moves it to memory and sends `Authorization: Bearer` on each request. Tokens are stored hashed; devices are listed and revocable.
- No cookies, so no CSRF. Check the `Host` header against the bound address and port to blunt DNS rebinding.
- Live state uses server-sent events. Rate limits and request-size caps apply per device.
- Endpoints dispatch commands with origin `remote` (architecture.md §5). The server never returns file paths and never serves audio.
- Guests (party mode) get a separate role token that can only call `party.request`.

## 7. Themes and custom CSS

- Themes are data: JSON, images, and CSS without `@import`. Never JavaScript.
- A theme file sets design tokens only. It is validated with `ThemeFileSchema`: known tokens, OKLCH colors, values from a character and function allowlist (no `url()`, escapes or declaration breaks), and strict objects. Values are applied one property at a time through the CSSOM (ADR-382).
- `.nusictheme` is a zip. Limits: 20 MB compressed, 60 MB expanded, 200 entries, images up to 8192 px a side. Reject absolute paths, `..`, symlinks and file types outside the allowlist (`json`, `css`, `png`, `jpg`, `webp`, `svg` served only as images; an SVG that refers to anything outside itself is refused, ADR-548).
- User and theme CSS load as constructable stylesheets adopted on `document`.
- **Security prompts are immune to styling.** Consent screens, the cookie warning, deep-link and local-source confirmations, remote pairing and delete confirmations use native `dialog.showMessageBox`, or render inside a closed shadow root with `all: initial` and their own stylesheet, or show while no theme, theme CSS or user stylesheet applies (ADR-545). A theme must not be able to hide or disguise them (tested with a hostile theme fixture).
- Safe mode (`--safe-mode`, or offered after repeated crashes) loads the default theme with no custom CSS.
- **Profiles are data too.** A `.nusicprofile` is JSON of at most 1 MiB, read bounded and checked with `ProfileFileSchema`. Only `profile`-scope settings that pass their own schemas are taken from it; app, library and device settings (tool paths, network options, integrations, hidden settings) in a file are ignored, a file's key bindings may give arguments only to UI and engine commands, and hearing protections stay at their defaults (ADR-430).

## 8. Safety beyond security

- **Data:** watched-root files are never modified without an explicit action. Tag writes run in the tagger utility and are atomic. The tagger resolves symlinks, re-asserts that the real path is inside a registered library root (or, for a download, its job's staging directory), refuses files the user can't write, copies the file to a `.nusic-tmp-<uuid>-<name>` sibling (a reflink where the filesystem supports it), edits the copy, fsyncs it, renames it over the original and fsyncs the folder. On Windows, a target that is busy is retried for up to 2 s, then the error is reported. Sidecar files such as `.lrc` are written next to user files only if the user enabled that; otherwise they live in the app cache.
- **Hearing:** an always-on safety limiter; EQ auto-preamp; volume ramps; restore paused; capped restore volume when the output device changes; optional maximum volume and listening-time reminders.
- **Photosensitivity:** nothing flashes faster than 3 Hz; a calm-visuals option; reduced motion honored everywhere.
- **Accounts:** an hourly request budget; clear warnings before cookies are used; "disconnect and wipe tokens" for every integration.
- **Disk:** free-space floor (default 1 GB); per-download size and duration caps; staging cleaned at launch.
- **No exec hooks.** Nusic never runs user-configured shell commands, so an imported profile or theme cannot smuggle one in.

## 9. Checklist (run at every milestone gate)

- [ ] webPreferences, per-window CSP and navigation tests are green
- [ ] Fuse matrix verified on both flavors
- [ ] No IPC channel without a zod schema, a sender-origin check and a test
- [ ] Origin checks use `allowedOrigins()`; no hardcoded origin strings
- [ ] No `dangerouslySetInnerHTML`, `innerHTML`, `eval` or `new Function` outside `src/viz`
- [ ] No `child_process` outside `src/main/tools` and the downloads runner (electron-updater's install is the exception in §3)
- [ ] No image or media decoding in main
- [ ] No filesystem writes outside library roots, `userData`, or a path the user chose (the AppImage an update replaces is the exception in §3)
- [ ] Every new external host is in services.md, the allowlist and Network Activity
- [ ] Every new feature that sends data off-device defaults off or is disclosed in onboarding
- [ ] No network I/O happens before confirmation for deep-link, clipboard or dropped URLs
- [ ] Secrets only through `safeStorage`; log-scan test passes
- [ ] `npm audit` and `npm audit signatures` clean or triaged in DECISIONS.md
- [ ] Hostile fixtures pass (metadata, URLs, filenames, themes, deep links, playlist files)
