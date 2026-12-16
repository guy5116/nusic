# Spike S7: permission allowlist (ADR-011)

**Question.** Under deny-by-default `setPermissionRequestHandler` + `setPermissionCheckHandler` (+ `setDevicePermissionHandler` → `false`), what is the smallest per-window allowlist that lets

1. the engine list audio output devices with labels (`enumerateDevices()`) and call `HTMLMediaElement.setSinkId()` / `AudioContext.setSinkId()` on a non-default device, and
2. the UI list installed fonts (`window.queryLocalFonts()`)?

…while `getUserMedia` stays denied and nothing opens the microphone or camera.

**Answer.** Engine: one **check**, `speaker-selection`. UI: one **check**, `local-fonts`. Neither window needs a **request** permission. `queryLocalFonts()` needs no user activation once the check passes, and it works with the window hidden.

## Setup

- Electron 45.7.0 (Chromium 156.0.8078.129), CachyOS, Hyprland on Wayland, PipeWire with the PulseAudio API.
- Two real output sinks: HDMI (monitor speakers) and a Bluetooth headset (the default sink), plus two microphones. No camera.
- `main.cjs` is a standalone harness. It uses a temp `userData`, `app.enableSandbox()`, and the same privileged `nusic-app` scheme as the app. The engine page loads from `nusic-app://nusic/engine/…` and the UI page from `nusic-app://nusic/renderer/…`, each with its CSP from security.md §2. Both windows are hidden and use the app's hardened `webPreferences`; the engine also has `backgroundThrottling: false` and `autoplayPolicy: 'no-user-gesture-required'`.
- Every request, check and device-permission callback is logged with the permission, `mediaType`, origin and window. The allowlist comes from `ALLOW`. An entry is `perm` or `perm:mediaType`, so `media:audio` can be tested apart from `media`.
- Probes run through `webContents.executeJavaScript(code, userGesture)`. The UI probe runs twice: without and with simulated user activation.
- Routing proof (`ROUTE=2|3`): the engine plays a −60 dBFS 440 Hz tone. The harness finds its own sink-inputs with `pactl` (matched by the process tree) and reads each stream's peak with `parec --monitor-stream`. This shows which physical sink actually carries the signal, not just what `sinkId` claims.

## Rerun

```sh
node spikes/s7/run.mjs                      # the whole matrix: summary on stdout, raw JSON in spikes/s7/out/results.json
ALLOW='{"engine":{"request":[],"check":["speaker-selection"]}}' ROUTE=3 \
  node_modules/.bin/electron spikes/s7/main.cjs   # one run, prints S7RESULT {json}
ROUTE=2 ROUTE_PATHS=ctor,live,element,resetFirst,beforeResume …  # per-path routing checks
S7_USER_DATA=/some/dir …                    # reuse a profile (device-id stability)
```

`spikes/s7/out/summary.txt` holds the last full run.

## Raw results (2026-12-15)

Device ids are truncated to 8 characters. `Y`/`n` is the handler's answer. Every probe in every run produced the same set of permission events, shown below.

| Allowlist | Outputs listed | Labels | `setSinkId(non-default)` element / context | `permissions.query` microphone | Fonts (no gesture / gesture) |
|---|---|---|---|---|---|
| nothing | 1 (`""`, no label) | no | no target to pick; a made-up id → `SecurityError: No permission to use requested device` | denied | 0 / 0 |
| engine check `media` (any type) | 3 | yes | ok / ok | **granted** | – |
| engine check `media:audio` | 3 | yes (also **3 microphones with labels**) | ok / ok | **granted** | – |
| engine check `speaker-selection` | 3 | yes (outputs only; inputs stay one anonymous entry) | ok / ok | denied | – |
| engine **request** `speaker-selection` | 1 | no | no target | denied | – |
| current `guards.ts` allowlist | 3 | yes | ok / ok | **granted** (and `media:video` checks pass) | 925 / 925 |
| ui **request** `local-fonts` | – | – | – | – | 0 / 0 |
| ui check `local-fonts` | – | – | – | – | 925 / 925 |
| **proposed:** engine check `speaker-selection`, ui check `local-fonts` | 3 | yes | ok / ok | denied | 925 / 925 |

Permission events seen (identical in every run):

- engine: `check media:audio`, `check speaker-selection`, `check media:video` (from `enumerateDevices`/`setSinkId`); `request media [audio]` (from `getUserMedia`).
- ui: `check local-fonts` (from `permissions.query` and `queryLocalFonts`); `request media [audio]` (from `getUserMedia`); `check media:audio`, `check speaker-selection`, `check media:video` (from `enumerateDevices`).
- No **request** was ever made for `speaker-selection` or `local-fonts`. `setDevicePermissionHandler` was never called. `getUserMedia({audio})` was `NotAllowedError` in every configuration, including those that pass the `media:audio` check, because only the request handler gates capture. `getUserMedia({video})` was `NotFoundError` (no camera, so Chromium never asked). No prompt UI exists in Electron; nothing appeared.
- `navigator.permissions.query({ name: 'speaker-selection' })` throws `TypeError` in Chromium 156 (not a queryable name). `query({ name: 'local-fonts' })` mirrors the check handler (`denied`/`granted`).
- With the check denied, `queryLocalFonts()` resolves to an **empty array**; it does not throw.

Routing proof with the proposed allowlist (`ROUTE=3`: one running `AudioContext` playing a tone, peaks per sink-input):

```
setSinkId(<HDMI id>) -> sinkId 52c90d2e; streams #20204 Bluetooth peak=0  | #20210 HDMI peak=33
setSinkId('')        -> sinkId ''      ; streams #20204 Bluetooth peak=33 | #20210 HDMI peak=0
setSinkId(<HDMI id>) -> sinkId 52c90d2e; streams #20204 Bluetooth peak=0  | #20210 HDMI peak=33
setSinkId('default') -> sinkId default ; streams #20204 Bluetooth peak=33 | #20210 HDMI peak=0
```

(peak 33 ≈ −60 dBFS, the test tone.) Chromium keeps one OS stream open per device it has used and moves the signal between them.

`ROUTE=2` per path: `new AudioContext({ sinkId })`, `setSinkId` on a running context, `setSinkId` before `resume()`, and `<audio>.setSinkId` all put the tone on HDMI. **Anomaly (reproduced 4 of 4 runs):** on a fresh context, `await setSinkId(''); await setSinkId(id); resume()` reports `sinkId === id` but **no signal reaches any sink**.

Device-id stability: two launches with the same `userData` produced identical output ids (`ade1a058`, `c6234e45`). Ids differ in every fresh profile, because Chromium salts them per profile.

## Not determined here

- Windows: the same handlers should behave the same way, since this is Chromium-side logic, but labels and `setSinkId` on WASAPI were not run. This is a `[manual]` check on the maintainer's Windows machine: `node_modules\.bin\electron spikes\s7\main.cjs` with the proposed `ALLOW` and `ROUTE` unset. The routing proof is Linux-only because it uses `pactl`/`parec`.
- macOS: not tested (best effort).
