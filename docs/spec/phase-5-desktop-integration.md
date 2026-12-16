# Phase 5 — Desktop integration and power-user features

**Goal:** Nusic behaves like a native part of the desktop and can be driven entirely from the keyboard, the command line and a phone.

Read with: platform-notes.md, security.md (§4 network, §6 LAN remote), keybindings.md, architecture.md §5.

## 5.1 Tray, mini player, OS integration

- **Tray** with controls and now-playing info. Close-to-tray, start minimized and launch at login are settings.
  - Linux trays depend on a StatusNotifierItem host. If none is detected, disable close-to-tray and explain why; a second launch always raises the window, so the app can never become unreachable.
  - Launch at login on Linux writes `~/.config/autostart/nusic.desktop` (Electron's login-item API does not cover Linux).
- **Mini player** window with three layouts: strip, square art, text-only. Its window title is exactly `Nusic Mini` so compositor rules can float or pin it; Wayland does not let apps set always-on-top or window position themselves. Ship example rules for Niri and Hyprland in the docs, checked against current compositor versions.
- **Windows:** taskbar thumbnail buttons, taskbar progress, jump list.
- **Linux:** `.desktop` actions (Play/Pause, Next), symbolic tray icons for light and dark panels.
- **Global shortcuts** are opt-in. On Wayland they need the GlobalShortcuts portal, which not every compositor implements; the documented path there is MPRIS (`playerctl`) and the CLI. Global shortcuts must not disable Chromium's `HardwareMediaKeyHandling`; that also removes MPRIS and SMTC (ADR-007).

## 5.2 Command palette, keybindings, Vim mode

- Palette (Ctrl+K): fuzzy search over commands, tracks, albums, playlists and settings. Typing "crossfade" jumps to that setting.
- Remappable keybindings with chords, edited in a UI or as JSON, with conflict detection and `when` contexts (keybindings.md).
- Optional Vim mode: `j`/`k`, `gg`/`G`, `/` to search, `dd` to remove from the queue.

## 5.3 CLI, deep links, smart input

- **CLI** through single-instance forwarding: `nusic --toggle | --next | --prev | --add <url> | --import <file> | --play <query> | --status`. `--status` prints now-playing JSON for status bars and scripts.
- Optional fast path: a control socket at `$XDG_RUNTIME_DIR/nusic/control.sock` (mode 0600) or a per-user named pipe on Windows, speaking JSON lines, limited to the `cli` origin's commands.
- **Deep links:** `nusic://import?url=…` opens the import sheet showing the URL. No network call or download happens until the user confirms. Registration and argv handling follow security.md threat 10. Deep-link registration only works for installed packages (pacman, deb, NSIS), not a bare AppImage.
- **Drag and drop** anything: files, folders, URLs, M3U, CSV.
- **Clipboard check** (opt-in): only when the window gains focus; never polls; never logs contents; offers the URL, does not resolve it.

## 5.4 Folders and portability

- **Watch folders** (for example `~/Downloads`): new audio files are offered for import, or auto-imported by rules. Files are magic-byte checked before any tool touches them.
- **Portable library mode:** the database and covers live in `<library>/.nusic/`, paths are relative with `/` separators, and the same library works from Linux and Windows.
  - Lock file with host name, PID and a heartbeat; a stale lock (no heartbeat for 2 minutes) can be taken over after a prompt.
  - Schema guard: refuse to open a library whose schema is newer than this install understands (data-model.md).
  - WAL needs a local filesystem. On a network share, switch that library to `journal_mode=DELETE` with exclusive locking and warn about speed.
  - If the folder is read-only (for example an NTFS volume left hibernated by Windows Fast Startup), open the library read-only and explain how to fix it.
- **Device export:** sync chosen playlists to a folder, USB stick or phone mount, with optional transcode (for example MP3 192 kbps), an ID3v2.3 compatibility option, relative-path M3U8 files, and incremental updates.
- **Library manifest:** export a JSON file listing every downloaded track's source URL, tags and playlist membership. "Rebuild from manifest" on a new machine queues the downloads again (subject to the rate budget). No audio is stored in the manifest.

## 5.5 LAN remote and party mode

Follow security.md §6 exactly.

- A small mobile-friendly page served by Nusic (its own bundle, its own CSP): now playing, controls, queue, library search, add to queue.
- The enable dialog states that traffic is unencrypted and should only be used on a trusted network. First enable may trigger an OS firewall prompt; explain it.
- **Party mode:** a guest role can only request songs. The host approves or auto-approves, with per-guest rate limits and optional voting.

## 5.6 Integrations

- **Discord Rich Presence** (off by default): track and artist only, never file names. Uses a public application ID (services.md).
- **Track-change notifications** with art (opt-in).
- **Now-playing file** (opt-in): on track change, write `now-playing.json` and `cover.jpg` to a folder the user chose, for OBS overlays, status bars and widgets. Nusic never runs user-configured commands.

## 5.7 Backups, updates, privacy

- **Backups:** export and import settings, profiles, themes, playlists (M3U8 and JSON) and a full app-data archive.
- **App updates:** electron-updater from GitHub Releases for AppImage and NSIS installs: check and notify by default, auto-install opt-in. pacman and deb installs never self-update; they show "updates come from your package manager".
- **Privacy dashboard and Network Activity:** each integration's on/off state, what it sends and when it last connected, plus the live `net_log` (host, purpose, time, bytes), including tool invocations.
- **Diagnostics:** tool versions and health, storage backend for secrets, database stats, recent errors, "Copy debug report" (redacted).

## Exit criteria

- [ ] `[auto]` Every user-facing action is a registered command with a palette entry; a test walks the registry and fails on orphans.
- [ ] `[auto]` Origin allowlists hold: a `remote` or `deeplink` origin cannot dispatch commands outside its list.
- [ ] `[auto]` Remote server: missing, wrong or revoked tokens get 401; the token never appears in server logs; rate limits apply; the `Host` check rejects a foreign host; the server stops when disabled or on quit.
- [ ] `[auto]` A deep link with a hostile payload produces only the confirmation sheet.
- [ ] `[auto]` Portable library: opens from a different mount path and from a Windows-style path with stats intact; a newer schema is refused; a stale lock is detected.
- [ ] `[auto]` Manifest export then rebuild (against the fake yt-dlp) recreates tracks and playlists.
- [ ] `[auto]` Close-to-tray is disabled when no tray host is present (simulated).
- [ ] `[local]` Keyboard-only walkthrough of every view recorded as a Playwright script.
- [ ] `[manual]` Tray, mini player, launch at login and media keys behave on the maintainer's Linux compositor and on Windows.
- [ ] `[manual]` Phone pairing and party mode work on a home network.
