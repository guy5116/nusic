# Phase 0 — Foundation, security baseline and spikes

**Goal:** a hardened, well-structured empty shell, plus answers to the technical questions the rest of the plan depends on. Later phases plug in without re-plumbing.

Read with: architecture.md, security.md, testing.md, platform-notes.md.

## 0.1 Scaffold and tooling

- electron-vite project with strict TypeScript; separate bundles for main, each preload, engine, tasks, renderer.
- ESLint (typescript-eslint strict-type-checked, react-hooks, plus restricted-syntax rules for the bans in security.md §9), Prettier, Stylelint (token-only colors), Vitest, Playwright.
- Every script in CLAUDE.md's command table exists, even if some are stubs that print "not implemented until milestone X.Y".
- `src/shared/constants.ts` with the names from CLAUDE.md.
- `scripts/shot.ts`: launches the dev or e2e build with Playwright, navigates to a named view, saves PNGs to `.artifacts/shots/`. This is how UI work gets looked at.
- CI on GitHub Actions (Ubuntu and Windows): install per platform-notes.md §CI, `npm run check`, E2E under xvfb on Linux, package both flavors, `npm run fuses:check`, `npm run smoke`.
- Docs: `docs/STATUS.md`, `docs/DECISIONS.md`, `docs/THEMING.md` stub.

## 0.2 Shell

- Windows: UI (frameless with a custom titlebar by default), hidden engine, on-demand tasks window; each with its own minimal preload.
- `nusic-app://` serves production bundles with per-window CSP. Dev uses the Vite server.
- `allowedOrigins()` and its use in every origin check (architecture.md §2).
- `nusic-media://` with manual Range support and CORS, serving generated fixtures by ID.
- Typed IPC: contract, router with sender and schema checks, generated preload API, typed events.
- `defineCommand` with the main dispatcher and origin allowlists; `defineSetting` with scopes. A handful of real entries prove each path (a main, an engine and a UI command; one setting per scope).
- Single-instance lock; second-instance argv goes through the CLI parser to the dispatcher. A `nusic://` URL in argv causes all other arguments to be ignored.
- `--smoke-test`: start, create windows, print `NUSIC_READY`, exit 0.

## 0.3 Persistence and logging

- better-sqlite3 + Drizzle: migration runner, WAL, `quick_check` at startup, daily backup, `meta` table with schema and minimum-app versions.
- Settings files with atomic writes, schema versions and migrations. Secrets file through `safeStorage`, with the Linux backend check.
- Redacting logger with rotating files. Diagnostics page stub showing versions and storage backend.
- Failure handling from architecture.md §10 for the engine, UI and database paths that exist so far.

## 0.4 Design foundation

- `tokens.css` with the default "Nightshift" values below, bundled fonts with script fallbacks, and the app shell: sidebar, content area, now-playing bar, right-panel slot, empty states. It should already look intentional.
- React Aria Components wired up with token-based styles for button, menu, dialog, slider, list.

```css
:root {
  --surface-0: oklch(0.17 0.010 60);   /* app background, warm charcoal */
  --surface-1: oklch(0.21 0.012 60);   /* panels */
  --surface-2: oklch(0.26 0.014 60);   /* raised, hover */
  --text-0: oklch(0.96 0.010 80);  --text-1: oklch(0.80 0.010 80);  --text-2: oklch(0.62 0.010 80);
  --accent: oklch(0.80 0.140 70);      /* amber; album art overrides it later */
  --accent-contrast: oklch(0.20 0.020 70);
  --radius-1: 6px; --radius-2: 10px; --radius-3: 16px; --radius-art: 8px;
  --space-unit: 4px; --density: 1;
  --font-ui: "Instrument Sans", "Noto Sans CJK JP", system-ui, sans-serif;
  --font-display: "Fraunces", "Noto Serif CJK JP", Georgia, serif;
  --font-mono: "JetBrains Mono", ui-monospace, monospace;
  --dur-fast: 120ms; --dur-med: 220ms; --ease-out: cubic-bezier(.2,.8,.2,1);
}
```

Design direction: album art leads and the UI recedes; one accent at a time; a serif display face for album and artist names, a grotesk for UI, tabular monospace for times; warm dark by default with first-class light themes; depth from soft layering and subtle grain rather than heavy gradients; motion quick (120–240 ms) and interruptible.

## 0.5 Security baseline and packaging

- Everything in security.md §2–§5 that applies to the shell: webPreferences, navigation guards, deny-by-default permissions, per-window CSP, scrubbed logging.
- electron-builder config for both flavors, fuses in `afterPack`, `asarUnpack` for native modules, artifact naming with the `-e2e` suffix.
- Targets: AppImage, pacman, deb; NSIS and portable. Packaging notes and known limits are in platform-notes.md.
- Third-party license notices generated into `resources/licenses/` and shown on an About page stub.

## 0.6 Spikes

Each spike is time-boxed to about a day, lives in `spikes/<id>/`, and ends with an ADR in `docs/DECISIONS.md` stating the decision, the evidence and what the affected spec sections should now say. Update those spec files as part of closing the spike.

| ID | Question | Decides |
|---|---|---|
| S1 | From the hidden engine window: what does `playerctl` show (name, metadata), are shuffle, loop and volume exposed, do media keys work, does Windows SMTC work, and does all of it survive playback from an `AudioBufferSourceNode` with no media element playing? | ADR-007: use Chromium's MediaSession integration, or run Nusic's own MPRIS service over D-Bus in main (and whether a silent media element is needed to hold the session) |
| S2 | Gapless: measure the gap and click→audio latency for (a) element start then crossfade handoff to a decoded buffer, (b) decode first, (c) WebCodecs + AudioWorklet streaming. Does `decodeAudioData` already trim MP3 encoder delay and padding? | ADR-008: the gapless strategy and memory cap; whether Nusic trims delay itself |
| S3 | `nusic-media://` Range + CORS + Web Audio: seek accuracy on CBR MP3, VBR MP3 with and without a Xing header, M4A, Opus, FLAC | ADR-018: confirms the protocol design and sets the seek-accuracy criterion per format |
| S4 | yt-dlp against YouTube Music search (`…/search?q=…#songs` with `--flat-playlist -J`): which fields come back (duration, artists, album, result type)? Per-invocation latency for the one-file binary versus the unpacked build | ADR-012: how candidates are fetched and which binary flavor to manage; feeds matching.md |
| S5 | Tag writing: round-trip title, artists, album, track numbers, cover art and an unknown frame on MP3, M4A, Opus, Ogg Vorbis and FLAC. Candidates: `node-taglib-sharp`, `taglib-wasm`; fallback: let yt-dlp embed for downloads only | ADR-009: the `TagWriter` implementation, ID3 version default, known format limits |
| S6 | React Aria `Table` + `Virtualizer` with 50,000 rows: scroll smoothness, multi-select, drag-and-drop, column resize, screen-reader output. Fallback: `@tanstack/react-virtual` with hand-built semantics | ADR-010: the collection component for big lists |
| S7 | Under the deny-by-default permission handlers: what is the smallest allowlist that lets the engine list output devices with labels and call `setSinkId`, and the UI list installed fonts? | ADR-011: the per-window permission allowlist |

S4 and S5 need the network or real files and are `[local]`.

## Exit criteria

- [ ] `[auto]` `npm run check` is green on Ubuntu and Windows CI.
- [ ] `[auto]` Security tests pass: webPreferences asserted for every window; each window gets its own CSP header; navigation and new windows blocked; IPC rejects malformed payloads and senders outside `allowedOrigins()`; a packaged build does not accept the dev origin.
- [ ] `[auto]` `nusic-media://` refuses unknown IDs and traversal, and answers Range requests with 206 and the right bytes.
- [ ] `[auto]` In the e2e flavor, the engine plays a generated tone through the Web Audio path and an analyser sees signal (proves the CORS setup).
- [ ] `[auto]` `npm run fuses:check` matches the matrix on both flavors; `npm run smoke` passes on the release flavor.
- [ ] `[auto]` A `nusic://` URL in argv with extra flags dispatches only `import.openSheet`.
- [ ] `[local]` Dev mode launches; `npm run shot -- shell` screenshots reviewed.
- [ ] `[local]` Spikes S1–S7 each have an ADR, and the spec files they affect are updated.
- [ ] `[manual]` **gate** Packaged release builds launch on the maintainer's Linux (Wayland) and Windows machines.
- [ ] `[manual]` The maintainer has answered the open decisions in STATUS.md that block packaging (`APP_ID` owner).
