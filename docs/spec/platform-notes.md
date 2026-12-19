# Platform notes

Things that behave differently per OS, plus packaging and CI. Items marked *(verify)* should be checked against the pinned Electron version before relying on them.

## Linux

**Wayland**

- Apps cannot set their own window position or always-on-top state; the compositor decides. Never depend on either. The mini player uses the fixed title `Nusic Mini` so users can write compositor rules for it; docs/DESKTOP.md has examples for Hyprland and niri.
- Frameless windows drag through `-webkit-app-region`. Offer "no titlebar at all" for tiling compositors.
- Global shortcuts need the XDG GlobalShortcuts portal, which several compositors don't implement. Electron 45.7 has a `GlobalShortcutsPortal` feature, but Nusic doesn't enable it: on Hyprland `register` reports success with or without it, so success proves nothing (ADR-316). The supported path is MPRIS plus the CLI, bound in the compositor (docs/DESKTOP.md).
- Clipboard reads only work while the window is focused, which matches the clipboard feature's design.
- A key held before a window has focus isn't reported, and modifiers don't repeat, so "hold Shift at startup" can't be seen. Safe mode asks when Shift is pressed as the window appears; `--safe-mode` and the crash offer always work (ADR-414). Windows repeats a held Shift, so holding it from launch works there (unverified).

**Media controls (MPRIS)**

- Chromium's MediaSession integration is the MPRIS service (ADR-007, verified with Electron 45.7 on Hyprland). It registers `org.mpris.MediaPlayer2.chromium.instance<pid>` with `Identity` from `app.setName` (`Nusic`), and no `DesktopEntry`. It exposes metadata, art, position and transport. It does not expose Shuffle, LoopStatus or a writable Volume. `playerctl -p chromium` can also match a Chromium browser; the CLI is the precise way to script Nusic.
- Media keys on Wayland arrive through the compositor or shell calling MPRIS, so they work whenever the MPRIS player is active. The engine's session anchor (architecture.md §7) keeps it active through pauses during buffer playback.
- The MPRIS player appears at the first Play of a run: a restored, paused session has none, so media keys cannot resume it (ADR-074). Chromium writes the artwork to a private temp file (`/tmp/.org.chromium.Chromium.XXXXXX`, 0600) for `mpris:artUrl` and deletes it at quit.
- Never pass `--disable-features=MediaSessionService` or `HardwareMediaKeyHandling`: either one removes the MPRIS player (and SMTC on Windows).

**Tray, autostart, notifications**

- The tray needs a StatusNotifierItem host. Detect it over D-Bus; without one, disable close-to-tray.
- Launch at login: write `~/.config/autostart/nusic.desktop` pointing at the installed binary. For an AppImage, use the `APPIMAGE` path and rewrite the file if it moves.

**Secrets**

- Electron picks the `safeStorage` backend from the desktop environment and falls back to `basic_text` (weak obfuscation) on desktops it doesn't recognize, which includes bare compositors. At startup, if a Secret Service provider is on the session bus and the desktop is unrecognized, set `--password-store=gnome-libsecret` before `ready` (verified on Hyprland with Electron 45.7; no relaunch needed, ADR-024). Always show the active backend in Diagnostics.

**Sandbox and package formats**

- The Chromium sandbox needs unprivileged user namespaces or a setuid helper. Arch-based systems allow user namespaces. Some distributions restrict them for unpackaged binaries, which breaks AppImages unless the user installs an AppArmor profile. Never tell users to pass `--no-sandbox`; point them to the deb or pacman package, which installs what the sandbox needs. electron-builder's AppRun adds `--no-sandbox` itself wherever `unshare -Ur true` fails, so Nusic refuses to start with that switch and its error says the above (ADR-583).
- AppImage also needs FUSE on the host.
- Self-update is only for AppImage. pacman and deb installs are updated by the package manager.
- `nusic://` deep links need a `.desktop` file with the scheme handler, which only installed packages provide.
- Provide a PKGBUILD for the AUR.

**Audio and devices**

- Output goes through whatever Chromium uses (PipeWire or PulseAudio). Users may also route streams with external tools, which Nusic cannot see.
- Device identity can be coarse (a "default" device that changes underneath). Per-device profiles fall back to manual switching when identity is unreliable.

**Files**

- Large libraries can exceed the inotify watch limit; fall back to periodic rescans and mention the sysctl in Diagnostics.
- Deletion uses `shell.trashItem`.

## Windows

- **Media controls:** SMTC through Chromium's MediaSession (ADR-007), the same engine code as Linux. Set the AppUserModelID to `APP_ID` so the overlay and notifications show the right name and icon; this needs the installer's Start-menu shortcut to carry the same AUMID. `[manual]` behavior per the procedure in `spikes/s1/README.md`.
- **Taskbar:** thumbnail buttons, progress, jump list.
- **Code signing:** unsigned installers trigger SmartScreen warnings. Signing is a maintainer decision (STATUS.md). Without it, the updater still verifies file hashes from the release metadata over HTTPS.
- **ASAR integrity** is enforced here (and on macOS), not on Linux.
- **Firewall:** the first time the LAN remote listens, Windows may prompt. Explain this in the enable dialog.
- **Paths:** the sanitizer handles reserved names and trailing dots; warn near the 240-character limit.
- **Deep links:** the NSIS installer registers `nusic://` with `--` before the link, and the uninstaller removes it. The portable build registers nothing (ADR-335).
- **CLI output:** Nusic is a GUI-subsystem program, so `--status` prints only when its output is captured, not in an interactive console (ADR-332).
- **Window material:** Mica and Acrylic through `backgroundMaterial` on Windows 11 only.
- **Child processes:** `windowsHide: true`; kill trees with `taskkill /T /F`.
- **Tag writes:** replacing a file that another program holds open fails; the tagger retries for 2 s, then reports it. With taglib-wasm (ADR-009), UNC paths and drives mounted after the tagger started are outside its WASI preopens; those writes use buffer mode, up to 128 MB.

## macOS (best effort)

- Vibrancy for window material; standard media-key handling through MediaSession.
- Flipping fuses invalidates the code signature; re-sign afterwards. No notarization work is planned.

## Sharing one library between Linux and Windows

- Use portable library mode (phase-5-desktop-integration.md §5.4) on a volume both systems can write.
- Windows Fast Startup leaves NTFS volumes in a hibernated state that Linux mounts read-only. Nusic detects the read-only state and explains it; the fix is to disable Fast Startup or fully shut Windows down.
- Timestamps can differ slightly between filesystems and drivers; the scanner's 2-second tolerance avoids full rescans after switching systems.
- Both installs must be on app versions that understand the library's schema; the newer one will refuse to let the older one open a migrated library.

## CI (GitHub Actions)

- Install: `npm ci --ignore-scripts`, then run the installs that scripts would have done, explicitly: Electron's binary download (`node node_modules/electron/install.js`) and the native rebuild (`electron-builder install-app-deps`). Then `npm audit signatures`.
- Linux runners restrict unprivileged user namespaces for unpackaged binaries. For CI only, lift that restriction with the documented sysctl before launching Electron, so tests run with the sandbox **on**. Do not disable the sandbox in tests.
- E2E runs under xvfb. Audio tests don't need a sound card: use `OfflineAudioContext` or an analyser tap (testing.md §4).
- Jobs: check → e2e (e2e flavor) → package both flavors → fuses check → release smoke.
- Network tests (`test:net`) run only on manual dispatch.
