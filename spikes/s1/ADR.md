> Draft from the spike. The accepted text is ADR-007 in docs/DECISIONS.md, which supersedes this file.

## ADR-007 — OS media controls

**Context.** Phase 1.5 needs OS media controls: metadata, artwork, play/pause/next/previous, seek and position, over Linux MPRIS and Windows SMTC. They must keep working while audio comes from an `AudioBufferSourceNode` (gapless, ADR-008). The options were Chromium's MediaSession integration, or Nusic's own MPRIS service over D-Bus in main. Spike S1 (`spikes/s1/`) ran a standalone harness that mirrors the engine window: hidden, sandboxed, the engine CSP, `app.setName('Nusic')`. It used Electron 45.7.0 / Chromium 156 on Hyprland, drove the session bus with `busctl`, and covered eight playback scenarios. On this machine the media keys go through the Noctalia shell, which is an MPRIS client, so a D-Bus call is the media-key path. Evidence:
- **Works hidden** (same as shown). Bus name `org.mpris.MediaPlayer2.chromium.instance<pid>`, `Identity` `Nusic`. Title, artist, album, `mpris:length`, `Position` (from `setPositionState`), `PlaybackStatus` and every `Can*` property are correct.
- **D-Bus calls reach the page:**
  - `Play`, `Pause`, `PlayPause`, `Stop`, `Next` and `Previous` → the matching action handler.
  - `SetPosition` → `seekto {seekTime}`.
  - `Seek(±offset)` → `seekforward`/`seekbackward` **without** `seekOffset`.
- **Artwork** shows only for a `data:` URL. Chromium writes it to a temp file for `mpris:artUrl` and removes it on exit. `blob:` and `nusic-media://` URLs are dropped, and the protocol handler is never asked.
- **Not exposed:**
  - `Shuffle` and `LoopStatus` are absent.
  - `Volume` is a constant 1.0 and `Rate` is fixed at 1. `Set` on any of them returns no error and does nothing.
  - `DesktopEntry` is absent, even with `app.setDesktopName`.
  - Introspection returns an empty node. `Get`/`GetAll`/`Set` still work.
- **Buffer-only playback** registers while audible. After a pause, though, the session falls to `Stopped` with empty metadata, and every later call (Play included) reaches nothing. A `muted` `<audio>` element doesn't help. A **silent `<audio>` element**, unmuted, looping digital silence and played/paused with the transport, keeps the session `Paused` and fully controllable. It held for 120 s, and it works even when routed into the Web Audio graph, so it opens no second OS stream. With nothing playing there is no MPRIS player at all.
- `--disable-features=MediaSessionService` **or** `HardwareMediaKeyHandling` removes Chromium's MPRIS player entirely.
- An own service would need a new D-Bus dependency (npm registry, 2026-12-15): `dbus-next` 0.10.2 with no release since 2022 (fork `@particle/dbus-next` 0.11.x), `dbus-native`, or `mpris-service` 2.1.2 (wraps `dbus-next`, 2022). Windows would still need MediaSession for SMTC, so that would mean two code paths.

**Decision.** Use Chromium's MediaSession integration on every platform. Nusic does not run its own MPRIS service, and no D-Bus dependency is added.
- **Metadata.** The engine owns `navigator.mediaSession`. It sets `metadata` (title, artists joined for display, album, and artwork as a `data:` URL of the cached cover thumbnail) before playback starts and on every track change. It keeps `playbackState` and `setPositionState` current on play, pause, seek and track change.
- **Handlers.** The engine registers `play`, `pause`, `stop`, `previoustrack`, `nexttrack`, `seekto`, `seekforward` and `seekbackward`. Each handler only reports the action to main. Main maps it to a command and dispatches it with origin `mpris` on Linux and `smtc` on Windows and macOS. The engine never names an origin. `seekforward`/`seekbackward` arrive without an offset and use the Seek −/+ keybinding step (5 s, keybindings.md).
- **Session anchor.** The engine keeps one *session anchor*: an `<audio>` element looping a short silent WAV from a `blob:` URL, never `muted`, and routed into the graph through `createMediaElementSource`. The anchor plays whenever the transport is playing and pauses when it pauses, whichever deck makes the sound.
- **Flags.** Nusic never disables `MediaSessionService` or `HardwareMediaKeyHandling`.

**Consequences.**
- **Commands.** Over MPRIS, shells and `playerctl` get transport, seek, metadata and art, but not shuffle, repeat or volume. Those stay in Nusic's own UI, keybindings and CLI (5.3). The `mpris`/`smtc` origin allowlist shrinks to what can arrive.
- **Bus name.** The name is the generic `chromium.instance<pid>`, so `playerctl -p chromium` may also hit a Chromium browser. The CLI is the documented way to script Nusic specifically.
- **Anchor cost.** The anchor costs one idle media element and no OS stream.
- **Artwork.** Artwork bytes are Nusic's own cover thumbnails. Chromium decodes them in the sandboxed engine renderer, so main never decodes untrusted image bytes. A small thumbnail (≤ 512 px) keeps the `data:` URL cheap.
- **Startup.** Until metadata is first set, shells show the engine page `<title>`. The real 0.2 build shows `engine`, so the engine page title becomes `APP_NAME`.
- **Flags.** Phase 5 must not disable `HardwareMediaKeyHandling` to make `globalShortcut` media keys work, because doing so also removes MPRIS and SMTC.
- **Revisit.** Revisit with an own MPRIS service (and disable Chromium's with `--disable-features=MediaSessionService`) only if MPRIS shuffle, loop or volume, or a stable bus name, become a real user need.
- `[manual]` Windows SMTC was not testable here. The maintainer runs the procedure in `spikes/s1/README.md`: does the overlay show title, artist and art; do overlay buttons and hardware media keys reach the handlers; does the anchor hold through a pause; does the packaged build show "Nusic" with its icon (AUMID).
- `[local]` A physical media-key press on the maintainer's Hyprland setup (`HOLD` mode of the harness).

### Spec changes

1. **docs/spec/architecture.md §7, paragraph "OS media controls"**, replace with:
   > **OS media controls.** Chromium's MediaSession integration provides Linux MPRIS and Windows SMTC (ADR-007); Nusic runs no D-Bus service of its own. The engine sets `navigator.mediaSession.metadata` (artwork as a `data:` URL of the cached cover thumbnail; Chromium ignores `blob:` and custom-scheme artwork), `playbackState` and `setPositionState`, and registers `play`, `pause`, `stop`, `previoustrack`, `nexttrack`, `seekto`, `seekforward` and `seekbackward`. Handlers only report the action to main, which dispatches the command with origin `mpris` (Linux) or `smtc` (Windows, macOS). `seekforward`/`seekbackward` carry no offset and use the Seek −/+ step (5 s, keybindings.md). Because Chromium drops a paused session whose only audio was an `AudioBufferSourceNode`, the engine keeps a **session anchor**: one never-muted `<audio>` element looping silence from a `blob:` URL, routed into the graph, playing and pausing with the transport. MPRIS exposes no Shuffle, LoopStatus or writable Volume, and its bus name is `org.mpris.MediaPlayer2.chromium.instance<pid>`.

2. **docs/spec/architecture.md §5, origins table**, replace the `mpris`, `smtc` row with:
   > | `mpris`, `smtc` | `playback.*`, `queue.next/previous`, `player.seek`. Main assigns this origin to MediaSession actions reported by the engine (ADR-007) |

3. **docs/spec/platform-notes.md, Linux, "Media controls (MPRIS)"**, replace both bullets with:
   > - Chromium's MediaSession integration is the MPRIS service (ADR-007, verified with Electron 45.7 on Hyprland). It registers `org.mpris.MediaPlayer2.chromium.instance<pid>` with `Identity` from `app.setName` (`Nusic`), and no `DesktopEntry`. It exposes metadata, art, position and transport. It does not expose Shuffle, LoopStatus or a writable Volume. `playerctl -p chromium` can also match a Chromium browser; the CLI is the precise way to script Nusic.
   > - Media keys on Wayland arrive through the compositor or shell calling MPRIS, so they work whenever the MPRIS player is active. The engine's session anchor (architecture.md §7) keeps it active through pauses during buffer playback.
   > - Never pass `--disable-features=MediaSessionService` or `HardwareMediaKeyHandling`: either one removes the MPRIS player (and SMTC on Windows).

4. **docs/spec/platform-notes.md, Windows, "Media controls" bullet**, replace with:
   > - **Media controls:** SMTC through Chromium's MediaSession (ADR-007), the same engine code as Linux. Set the AppUserModelID to `APP_ID` so the overlay and notifications show the right name and icon; this needs the installer's Start-menu shortcut to carry the same AUMID. `[manual]` behavior per the procedure in `spikes/s1/README.md`.

5. **docs/spec/phase-1-library-playback.md §1.5**, replace the bullet "OS media controls as decided in ADR-007: …" with:
   > - OS media controls through Chromium's MediaSession (ADR-007): metadata, artwork (a `data:` URL of the cover thumbnail), play/pause/next/previous, seek and position on Linux (MPRIS) and Windows (SMTC). The engine keeps the session anchor (architecture.md §7) so controls survive pausing buffer-only playback. The engine page `<title>` is `APP_NAME`, because shells show it before the first metadata.

   and add to its exit criteria:
   > - [ ] `[local]` Linux: during buffer-only playback, pausing and then calling MPRIS `Play` over D-Bus resumes playback. `PlaybackStatus` reads `Paused` in between, and the metadata and art stay present.

6. **docs/spec/phase-5-desktop-integration.md, "Global shortcuts" bullet**, append:
   > Global shortcuts must not disable Chromium's `HardwareMediaKeyHandling`; that also removes MPRIS and SMTC (ADR-007).

7. **docs/DECISIONS.md**: replace the ADR-007 placeholder with this ADR.
