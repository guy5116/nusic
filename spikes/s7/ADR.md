> Draft from the spike. The accepted text is ADR-011 in docs/DECISIONS.md, which supersedes this file.

## ADR-011 — Permission allowlist

**Context.** security.md §2 denies every permission by default and leaves the per-window allowlist to spike S7. The engine must list output devices with labels and call `setSinkId` for the output picker (phase 4.3). The UI must list installed fonts for the font picker (phase 6). The placeholder in `src/main/security/guards.ts` allowed the engine `media` + `speaker-selection` checks and a `speaker-selection` request, and allowed the UI `local-fonts` as both a check and a request. Spike S7 (`spikes/s7/`; Electron 45.7.0 / Chromium 156; Hyprland, PipeWire; 2 real outputs, 2 microphones) logged every permission event under different allowlists. Evidence:
- With nothing allowed, the engine sees one unlabeled output with an empty id. `setSinkId` on any real id fails with `SecurityError`.
- An engine **check** of `speaker-selection` alone lists all outputs with labels. `HTMLMediaElement.setSinkId` and `AudioContext.setSinkId` then succeed, and the signal really moves to the chosen sink (peaks measured per PipeWire stream, back and forth). Microphones stay hidden, and `permissions.query('microphone')` stays `denied`.
- A `media` (or `media:audio`) check also works, but it exposes microphone labels and ids and reports the microphone as `granted`. Plain `media` also passes `video` checks.
- A **request** for `speaker-selection` or `local-fonts` was never made by any API tested. Granting it alone changes nothing.
- A UI **check** of `local-fonts` makes `queryLocalFonts()` return all 925 installed faces. It needs no user activation and works with the window hidden. Without the check it resolves to `[]` and does not throw.
- `getUserMedia` reaches only the request handler (`media`), so it stays `NotAllowedError` under every allowlist. No prompt ever appears.

**Decision.** Allow exactly this; everything else is denied.

| Window | Request handler | Check handler |
|---|---|---|
| engine | nothing | `speaker-selection` |
| ui | nothing | `local-fonts` |
| mini, tasks | nothing | nothing |

The handlers still require the requesting origin to be in `allowedOrigins()` and the window kind to be known, as they do now. `setDevicePermissionHandler` keeps returning `false`. `media` is never allowed, in either handler, for any window.

**Consequences.**
- `guards.ts` loses three entries: engine `request: ['speaker-selection']`, engine check `media`, and UI `request: ['local-fonts']`. Its tests change to match. A new unit test asserts that `media` is denied for every window in both modes.
- An `[auto]` E2E check (phase 4.3) asserts that, in the engine, `enumerateDevices()` returns labeled `audiooutput` entries and no labeled `audioinput`, and that `getUserMedia({ audio: true })` rejects with `NotAllowedError`.
- The output picker can run with the UI window closed, because device listing lives in the engine.
- Device ids are salted per profile. They were stable across restarts with the same `userData` and change when the profile is reset. Device profiles therefore key on the id and fall back to the label.
- The engine has an ordering rule. On a fresh `AudioContext`, `setSinkId('')` followed by `setSinkId(id)` reported the new id but produced silence (4 of 4 runs). The engine therefore creates contexts with `new AudioContext({ sinkId })` and never issues a no-op `setSinkId` before a real one.
- `[manual]` On the maintainer's Windows machine, run `spikes/s7/main.cjs` with the decided allowlist. Confirm that outputs are labeled, `setSinkId` succeeds on a non-default device, fonts are listed and `getUserMedia` is denied.

### Spec changes

1. **docs/spec/security.md §2, bullet "Permissions"**, replace with:
   > - **Permissions:** `setPermissionRequestHandler` and `setPermissionCheckHandler` deny by default; `setDevicePermissionHandler` returns `false`. The allowlist is per window and also requires an origin in `allowedOrigins()` (ADR-011): the engine passes only the `speaker-selection` **check**, which lists output devices with labels and allows `setSinkId` without exposing microphones; the UI passes only the `local-fonts` **check** for the font picker. No window is granted any permission **request**, and `media` is never allowed, so `getUserMedia` always fails and nothing can open the microphone or camera.

2. **docs/spec/phase-4-listening-library-tools.md**, the bullet "Output device picker using the permission allowlist from ADR-011.", replace with:
   > - Output device picker. The engine lists `audiooutput` devices (the `speaker-selection` check from ADR-011 gives labels) and switches with `setSinkId`. It creates contexts with `new AudioContext({ sinkId })` and never issues a no-op `setSinkId('')` before a real id: on Chromium 156 that sequence reported the new id but played silence. Device profiles key on the device id, which is stable per profile, and fall back to the label.

   and add to that phase's exit criteria:
   > - [ ] `[auto]` In the engine, `enumerateDevices()` returns labeled `audiooutput` entries and no labeled `audioinput`, and `getUserMedia({ audio: true })` rejects with `NotAllowedError`.
   > - [ ] `[manual]` Windows: the output picker lists devices by name and switching moves playback.

3. **docs/spec/phase-6-theming.md**, the "Fonts" bullet: replace "through the permission granted in ADR-011" with "through `queryLocalFonts()` (the UI's `local-fonts` check, ADR-011; no user gesture needed)". The rest of the bullet stays.

4. **docs/DECISIONS.md**: replace the ADR-011 placeholder with this ADR.
