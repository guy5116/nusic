# Spike S1: OS media controls (ADR-007)

**Question.** From the hidden engine window, what does the OS see through Chromium's MediaSession integration (Linux MPRIS)? Are shuffle, loop and volume exposed? Do D-Bus calls (the media-key path) reach `navigator.mediaSession` handlers? Does it survive a hidden window and buffer-only playback, and if not, does a silent `<audio>` element hold the session?

**Answer.** Chromium's bridge gives a working MPRIS player from a hidden, sandboxed window:

- Identity is `Nusic`.
- Title, artist, album, length and position come through. Artwork comes through only as a `data:` URL.
- Transport works: play, pause, toggle, stop, next, previous, seek and set-position all reach the page's action handlers.

It does **not** expose Shuffle or LoopStatus. Volume is a constant 1.0 and writes are ignored. The bus name is the generic `org.mpris.MediaPlayer2.chromium.instance<pid>`, and `DesktopEntry` is absent.

Buffer-only playback registers while audible. On pause, though, the session drops to `Stopped` and further Play calls are ignored. A **silent `<audio>` element**, kept playing and paused in step with the transport, fixes this, including when that element is routed into the Web Audio graph. It held the session through a 120 s pause. A **muted** element does not work.

## Setup

- Electron 45.7.0 (Chromium 156.0.8078.129), CachyOS, Hyprland on Wayland. `playerctl` is not installed, so the session bus was driven with `busctl --user`.
- On this machine the media keys are bound in Hyprland to the Noctalia shell (`… media toggle|next|previous`). Noctalia is an MPRIS client (`dev.noctalia.Mpris` on the bus), so a key press ends up as the same `org.mpris.MediaPlayer2.Player` D-Bus call this harness makes.
- `main.cjs` is a standalone harness. It uses a temp `userData`, `app.enableSandbox()` and `app.setName('Nusic')` (as `src/main/index.ts` does). It registers privileged `nusic-app` / `nusic-media` schemes with the app's privileges. The page is served from `nusic-app://nusic/engine/…` with the engine CSP from security.md §2. The window uses the engine's `webPreferences`: hidden, sandboxed, `backgroundThrottling: false`, `autoplayPolicy: 'no-user-gesture-required'`.
- The page sets `MediaMetadata` (title, artist, album, artwork) and `setPositionState({ duration: 180, position: 30 })`. It registers play, pause, stop, nexttrack, previoustrack, seekto, seekforward and seekbackward handlers that act like a player: pause suspends the context and pauses any element, and next/previous change the title.
- Audio is at most a −60 dBFS 440 Hz tone.
- Main then finds **its own** MPRIS name (bus names whose owner PID is the harness), reads `org.mpris.MediaPlayer2` and `…Player` with `GetAll`, tries `Set` on Shuffle, LoopStatus, Volume and Rate, and calls Pause, waits, then Play, PlayPause ×2, Next, Previous, Seek ±, SetPosition and Stop. After each call it records the page's received actions and the new PlaybackStatus and Metadata.

Scenarios (`SCENARIO=`):

| Scenario | What plays |
|---|---|
| `element` | `<audio>` (blob: WAV tone), direct output |
| `element-webaudio` | the same element through `createMediaElementSource` → context (what MediaElementDeck does) |
| `buffer` | `AudioBufferSourceNode` only, no media element |
| `buffer+muted-element` | buffer + looping `<audio>` with `muted = true` |
| `buffer+vol0-element` | buffer + looping `<audio>` with `volume = 0` |
| `buffer+silent-element` | buffer + looping `<audio>` of digital silence, unmuted, direct output |
| `buffer+anchor-webaudio` | buffer + looping silent `<audio>` routed into the context (no second OS stream) |
| `metadata-only` | nothing playing, metadata set |

Variants: `SHOW=1` (visible window), `ART=data|blob|media` (artwork as a `data:` URL, a `blob:` URL of the fetched cover, or the `nusic-media://cover/1` URL itself), `DESKTOP_NAME=nusic.desktop` (`app.setDesktopName`), `PAUSE_WAIT=<ms>`, `DISABLE_FEATURES=<feature>` (appends `--disable-features`), and `HOLD=<ms>` (manual mode).

## Rerun

```sh
node spikes/s1/run.mjs                       # every scenario: summary on stdout, raw JSON in spikes/s1/out/results.json
node spikes/s1/run.mjs buffer element        # selected scenarios -> out/results-partial.json
SCENARIO=buffer+anchor-webaudio node_modules/.bin/electron spikes/s1/main.cjs | node spikes/s1/show.cjs
SCENARIO=buffer+anchor-webaudio HOLD=60000 node_modules/.bin/electron spikes/s1/main.cjs   # manual: press media keys, watch actions print
```

`spikes/s1/out/summary.txt` holds the last full run.

**Caution:** never send D-Bus calls to a `chromium.instance*` name you have not matched to your own PID. Other Electron apps, including other test runs of Nusic, use the same name pattern. `HOLD` mode prints the harness's own name.

## Raw results (2026-12-15)

Root interface (`org.mpris.MediaPlayer2`), identical in every scenario:

```
Identity "Nusic"   CanQuit false   CanRaise false   HasTrackList false
SupportedMimeTypes []   SupportedUriSchemes []   DesktopEntry: absent (also with app.setDesktopName('nusic.desktop'))
Introspect: returns an empty <node></node>, so busctl introspect lists nothing; GetAll/Get/Set still work
Bus name: org.mpris.MediaPlayer2.chromium.instance<pid>
```

Player interface while playing (`element`, `ART=data`):

```
PlaybackStatus Playing   Rate 1   MinimumRate 1   MaximumRate 1   Volume 1
CanControl/CanPlay/CanPause/CanSeek/CanGoNext/CanGoPrevious true
Position 31519579 (µs; follows setPositionState)
Metadata: xesam:title "Spike Track 1", xesam:artist ["Spike Artist"], xesam:album "Spike Album",
          mpris:length 180000000, mpris:trackid /org/chromium/MediaPlayer2/TrackList/Track<hash>,
          mpris:artUrl file:///tmp/.org.chromium.Chromium.<random>
Shuffle: absent   LoopStatus: absent
Set Shuffle=true / LoopStatus=Playlist / Volume=0.5 / Rate=1.0: no D-Bus error, no effect (Volume stays 1)
```

Artwork: `data:` → `mpris:artUrl` points to a temp file that Chromium writes and removes on exit (none were left in `/tmp`). `blob:` → no artUrl. `nusic-media://…` → no artUrl, and the protocol handler was never even asked for the image. Chromium only takes artwork from schemes it can fetch itself.

D-Bus call → page action (identical for `element`, `element` shown, `element-webaudio`, `buffer+vol0-element`, `buffer+silent-element` and `buffer+anchor-webaudio`):

| D-Bus call | Action received | PlaybackStatus after |
|---|---|---|
| Pause | `pause` | Paused (still on the bus after 3 s; after 120 s for `buffer+anchor-webaudio`) |
| Play | `play` | Playing |
| PlayPause ×2 | `pause`, then `play` | Paused, Playing |
| Next / Previous | `nexttrack` / `previoustrack` | Playing; title updates to Track 2 / Track 1 |
| Seek +5 s / −3 s | `seekforward` / `seekbackward`, **no `seekOffset`** | Playing |
| SetPosition(trackid, 60 s) | `seekto {seekTime: 60, fastSeek: false}` | Playing; Position 60.6 s |
| Stop | `stop` | Stopped (Paused for `element-webaudio`) |

Buffer-only and muted element:

| Scenario | While playing | After Pause |
|---|---|---|
| `buffer` | on the bus, Playing, full metadata and art | `pause` delivered, then **Stopped with empty metadata**; Play, PlayPause, Next, Seek and so on reach nothing |
| `buffer+muted-element` | same as buffer | same as buffer: **fails** |
| `buffer+vol0-element` | Playing | Paused; every later call works |
| `buffer+silent-element` | Playing | Paused; every later call works |
| `buffer+anchor-webaudio` | Playing | Paused; every later call works, also after a **120 s** pause |
| `metadata-only` | **no MPRIS name at all** | – |

Hidden vs shown: no difference (`element` vs `element (shown)`).

Disabling Chromium's integration (`DISABLE_FEATURES=…`, `SCENARIO=element`): with `MediaSessionService` there is no MPRIS name for the process, and the same with `HardwareMediaKeyHandling`. Disabling either one removes the MPRIS player. An own-MPRIS design would use the first. Nusic must never set the second, which some Electron guides suggest so that `globalShortcut` can take the media keys.

D-Bus libraries an own service would need (npm registry, 2026-12-15): `dbus-next` 0.10.2 (last modified 2022), fork `@particle/dbus-next` 0.11.4, `dbus-native` 0.16.3, `@httptoolkit/dbus-native` 0.1.5, `mpris-service` 2.1.2 (wraps `dbus-next`, 2022).

Read-only observation on the real app: a dev build of Nusic (another spike's run of `out/main/index.js`, whose 0.2 engine sets no MediaSession data) was on the bus as `chromium.instance<pid>` with Identity `Nusic` and `xesam:title "engine"`, the engine page's `<title>`. The hardened engine registers just like the harness, and until metadata is set, shells show the page title.

## Windows SMTC: manual procedure (maintainer) `[manual]`

Needs Windows 10/11 with the repo checked out, `npm ci --ignore-scripts` and `npm run setup` done. Use headphones, because the tone is quiet but audible.

1. In a terminal at the repo root, run with `SCENARIO=element` first and `SCENARIO=buffer+anchor-webaudio` second (PowerShell: `$env:SCENARIO='element'; $env:HOLD='90000'; node_modules\.bin\electron spikes\s1\main.cjs`). The harness sets `AppUserModelID` `io.github.owner.nusic`, plays a quiet tone, and prints every action it receives.
2. Open the media overlay: press a volume key, or use the media control in Quick Settings on Windows 11. Record:
   - (a) Does a session appear?
   - (b) Which app name and icon does it show? Expected `electron.exe` or a blank name, because no Start-menu shortcut carries that AUMID.
   - (c) Do title "Spike Track 1", artist "Spike Artist" and the cover show?
3. Press the overlay's previous, play/pause and next buttons, then the keyboard's hardware media keys. Each press should print `previoustrack`, `pause`/`play` and `nexttrack`. Record any that don't print.
4. With `buffer+anchor-webaudio`: pause from the overlay, wait 60 s, press play. Does the overlay still show the session, and does `play` print?
5. Repeat steps 2–3 with the **packaged** build once phase 1.5 wires MediaSession into the engine (`npm run package`, install the NSIS build). Record whether the overlay shows "Nusic" and the app icon. That depends on `app.setAppUserModelId(APP_ID)` matching the installer's shortcut.
6. Paste the console output and answers into STATUS.md under "Awaiting maintainer".

## Not determined here

- Windows SMTC and Windows hardware media keys: manual procedure above.
- A physical media-key press on this machine. It was not sent, because the Noctalia shell picks its own "active" player and could have toggled the maintainer's other players (KDE Connect phones, Firefox). The D-Bus calls the harness makes are the same calls the shell makes. `[local]` check: run `HOLD` mode and press the keys.
- macOS: not tested.
