# Phase 7 — Eye candy and cosmetic polish

**Goal:** the "wow" layer, built on everything above.

Read with: security.md (§2 CSP, §8 photosensitivity), architecture.md §7 (analysis data).

## 7.1 Stage view

- A full-window now-playing view (F11 or double-click the art): large art; an animated background (blurred art with slow drift, or a WebGL gradient mesh from the art palette); synced lyrics that scroll smoothly with the active line emphasized (word-level when enhanced LRC exists); track info; an up-next peek.
- Idle mode hides the chrome after N seconds.

## 7.2 Visualizers

- Canvas2D and WebGL2: spectrum bars (log-frequency, smoothed, peak caps), mirrored, radial, oscilloscope and Lissajous (stereo), spectrogram waterfall, particles. Colors come from theme tokens.
- Data arrives from the engine at up to 60 Hz (frequency plus left and right time-domain); drawing interpolates to the display rate. A frame-rate cap setting (default: display rate up to 144) saves GPU for people gaming alongside.
- Run behind the Stage view or as a mini visualizer in the now-playing bar. Stop drawing when hidden.
- **Milkdrop presets through Butterchurn:** presets compile equations at runtime, so Butterchurn runs only in the `nusic-viz://` iframe with its own CSP (`'unsafe-eval'` there and nowhere else), no preload and no IPC. It receives time-domain audio data by `postMessage` and renders from supplied audio levels (check Butterchurn's current API for the manual-levels render option). Preset browser, favorites, auto-cycle, beat-triggered transitions.

## 7.3 Waveform seekbar

- Precomputed peaks from the analysis pass, played and unplayed coloring, hover time, smooth scrubbing, and chapter markers where the file or its source provided chapters.

## 7.4 Now-playing skins

- Vinyl (the record spins; the tonearm shows progress), Cassette (moving reels, tape counter), CD, Minimal. CSS and Canvas only, theme-aware.
- Stretch: classic Winamp `.wsz` skins through Webamp (MIT). Write an ADR on driving it from Nusic's engine before building.

## 7.5 Motion pass

- View Transitions for the album grid → album page shared-element morph; queue reorder animation; hover and press micro-interactions; skeleton loading states; toast choreography.
- All durations and easings are tokens; reduced motion is honored.
- **Beat-reactive accents** (opt-in, subtle): the accent glow follows low-frequency energy and never changes faster than 3 Hz.

## 7.6 Onboarding, Rewind, branding

- **Onboarding:** welcome with the tagline → choose folders → tool consent and install → privacy choices (MusicBrainz, lyrics, SponsorBlock, scrobbling) → pick a theme with live preview (including "sync with my desktop palette") → the legal notice → done. Empty states with personality.
- **Rewind:** a local, private year-in-review as story cards (top artists, hours listened, discoveries, late-night favorites), exportable as PNGs rendered locally. Uses imported history when present.
- **Branding:** app icon set (Linux symbolic icons, Windows `.ico` sizes), tray icons for light and dark panels, About page with third-party licenses.

## Exit criteria

- [ ] `[auto]` The Butterchurn frame has a different origin from the UI, no access to `window.nusic`, and cannot make network requests.
- [ ] `[auto]` No visualizer or beat effect changes luminance faster than 3 Hz (frame-difference test on recorded output); reduced-motion mode disables them.
- [ ] `[auto]` Visualizers fall back to Canvas2D when WebGL2 is unavailable, and stop drawing when hidden.
- [ ] `[auto]` Onboarding can be completed with the keyboard alone, and every step has accessible names.
- [ ] `[local]` Stage view with a visualizer sustains at least 60 fps at 1440p on the dev machine; the measured rate at the display's native refresh is recorded in STATUS.md.
- [ ] `[manual]` The maintainer signs off on Stage view, skins, motion and onboarding.
- [ ] `[manual]` Onboarding is usable with a screen reader (Orca or NVDA).
