# CLAUDE.md — Nusic

**Nusic — the new way to listen to music.**

Nusic is a local-first desktop music player built on Electron. It plays the user's own files (MP3 first; also M4A/AAC, Opus, Ogg Vorbis, FLAC, WAV) and makes bringing music in effortless. Paste a link from YouTube, YouTube Music, SoundCloud or Bandcamp, search for a song by name, or import a Spotify playlist, and Nusic resolves, downloads (via yt-dlp), tags, files and indexes the tracks. It should feel fast, look great out of the box, and let users customize every color, font and panel.

Every name comes from `src/shared/constants.ts`. Never hardcode them elsewhere.

| Constant | Value |
|---|---|
| `APP_NAME` / `APP_SLUG` | `Nusic` / `nusic` |
| `TAGLINE` | `The new way to listen to music` |
| `APP_ID` | `io.github.<owner>.nusic` (the maintainer sets `<owner>`; see docs/STATUS.md) |
| URL schemes | `nusic-app` (UI origin `nusic-app://nusic`), `nusic-media`, `nusic-viz`, `nusic` (deep links) |
| File names | `.nusictheme` theme packs, `.nusic/` portable-library folder, `~/Music/Nusic` default managed folder |

## Where the spec lives

This file holds only what applies to every session. Read the rest on demand. Do not `@`-import these files here; that would load all of them into every session.

| When you are… | Read |
|---|---|
| starting any session | `docs/STATUS.md` |
| working on phase N | `docs/spec/phase-N-*.md` |
| touching processes, windows, IPC, commands, settings, the audio engine or the queue | `docs/spec/architecture.md` |
| touching the database | `docs/spec/data-model.md` |
| touching protocols, CSP, permissions, child processes, the network, themes or anything on the security checklist | `docs/spec/security.md` |
| spawning yt-dlp, ffmpeg or Deno | `docs/spec/ytdlp-runner.md` |
| matching imported tracks to sources | `docs/spec/matching.md` |
| building file paths or names | `docs/spec/naming.md` |
| adding or calling an external host | `docs/spec/services.md` |
| doing anything OS-specific, packaging or CI | `docs/spec/platform-notes.md` |
| writing tests, fixtures or exit criteria | `docs/spec/testing.md` |
| adding a shortcut | `docs/spec/keybindings.md` |
| making a non-obvious choice | `docs/DECISIONS.md` |

## Rules

1. **Resume from `docs/STATUS.md`.** Read it first. Update it last: done, in progress (exact next step), next, blockers, pending manual checks, measurements.
2. **Work milestones in order** (0.1, 0.2, … as listed in each phase file). Foundations may be pulled forward; features may not.
3. **Exit criteria carry labels** (`docs/spec/testing.md`). `[auto]` is proven by a CI test. `[local]` you run on the dev machine. `[manual]` only the maintainer can tick: list it under "Awaiting maintainer" in STATUS.md and keep going unless the criterion says **gate**. Never tick a `[manual]` box yourself.
4. **Security rules are not negotiable** (`docs/spec/security.md`). Never weaken one to make a bug go away. If a rule blocks you, record a blocker and stop that line of work.
5. **Definition of done:** `npm run check` passes; new behavior has tests; for UI work, run `npm run shot` and look at the screenshots before claiming it works.
6. **Log decisions** as short ADRs in `docs/DECISIONS.md` (context → decision → consequences).
7. **When the spec is silent or two files disagree, do not guess quietly.** Take the safer reading, write an ADR, and flag it in STATUS.md.
8. **Dependencies:** the stack table below is approved. Ask before adding any other runtime dependency, and give each one a one-line justification in DECISIONS.md.
9. **Don't trust memory for fast-moving integrations.** Check yt-dlp flags against the pinned binary's `--help`, Spotify endpoints against the current Personal-tier reference, and Electron APIs against the pinned version. Each integration has a contract test.
10. **No copyrighted audio in the repo.** Fixtures are generated (`npm run gen:fixtures`).
11. **No telemetry.** Every outbound request goes through `src/main/net` or a declared child process, and every host is listed in `docs/spec/services.md`.
12. **Phase gate:** before calling a milestone or phase done, run the `phase-reviewer` subagent (`.claude/agents/phase-reviewer.md`). Fix its findings or log them.
13. **Git:** one branch per milestone, small conventional commits. Never push, tag or publish a release unless asked.
14. **Keep this file short.** New detail belongs in `docs/spec/`.

## Commands

| Command | Does |
|---|---|
| `npm run setup` | after `npm install`: Electron binary + native rebuild (lifecycle scripts are off, ADR-022) |
| `npm run dev` | electron-vite dev build with HMR |
| `npm run check` | typecheck + ESLint + Stylelint + unit tests |
| `npm run test` / `npm run test:e2e` | Vitest / Playwright against the e2e build flavor |
| `npm run test:net` | opt-in tests that hit real sites (never in CI by default) |
| `npm run shot -- <view>` | launch the app, open a view, save PNGs to `.artifacts/shots/` for you to Read |
| `npm run gen:fixtures` | generate audio and hostile-input fixtures |
| `npm run icons` | build every app and tray icon from `resources/brand/nusic.svg` |
| `npm run gen:library -- --tracks N` | generate an N-track library for perf tests |
| `npm run golden:record` / `golden:eval` | record and score the matcher dataset |
| `npm run package` / `package:e2e` | build the release / e2e flavor (fuses differ) |
| `npm run smoke` | launch the packaged release build with `--smoke-test` |
| `npm run fuses:check` | assert the fuse matrix on built artifacts |

Create these scripts in milestone 0.1 and keep this table true.

## Product principles

- **Local-first.** The library is files on disk plus SQLite. Everything works offline; online services only enrich.
- **Own your files.** Nusic never deletes or changes a file without an explicit user action. Deletes go to the OS trash. Batch operations show a preview and can be undone.
- **One-paste import.** Any supported link, search or playlist becomes tagged files in the right folder. Uncertain matches wait in a review queue instead of being guessed.
- **Private by default.** Every external service is opt-in or disclosed in onboarding, and visible in Network Activity.
- **Beautiful by default, customizable to the bone.** Album art leads. Every color, font, spacing and layout knob is a token or a setting. Themes are data, never code.
- **Keyboard-first.** Every action is a registered command, reachable from the palette and remappable.
- **Platforms.** Arch-based Linux on Wayland (including tiling compositors such as Niri and Hyprland) and Windows 10/11 are first-class. macOS is best-effort.

**Scope assumption:** a personal, non-commercial project that may be open-sourced later. Changing that affects code signing, Spotify access and legal exposure, so it is a maintainer decision (STATUS.md).

## Hard rules (legal and ethical)

- Nusic manages a **personal** library. **Never circumvent DRM.** Spotify, Apple Music, Tidal and Deezer are metadata sources only; never download audio from them.
- Downloading from sites like YouTube may conflict with their terms or with copyright law depending on content and country. Show a one-time notice at first run and highlight sources that permit downloads. No "bypass Premium/paywall" features.
- **No redistribution.** Nusic never serves library audio to other people. The LAN remote controls playback on the host; it does not stream.
- **Ship no secrets.** No bundled cookies, API secrets or shared Spotify client IDs. Public client identifiers a service expects apps to embed are the only exception (`docs/spec/services.md`).
- Respect each service's rules and rate limits (`docs/spec/services.md`).

## Tech stack (approved)

| Concern | Choice |
|---|---|
| Shell | Electron, latest stable; stay within the three supported majors |
| Build | electron-vite, TypeScript strict |
| UI | React 19; React Aria Components for accessible primitives and drag-and-drop; @tanstack/react-virtual for virtualized lists (ADR-010) |
| State / routing | Zustand / wouter |
| Styling | CSS Modules + CSS custom properties (tokens); no Tailwind |
| Animation / icons | Motion + View Transitions / Phosphor |
| Database | SQLite (better-sqlite3) + Drizzle migrations, WAL, FTS5 |
| Tags | music-metadata (read); taglib-wasm, pinned, behind a `TagWriter` interface in the tagger utility (write; ADR-009) |
| Validation / i18n | zod / i18next |
| Files | chokidar |
| Tests | Vitest, React Testing Library, fast-check, Playwright (`_electron`) |
| Packaging | electron-builder: AppImage, pacman, deb; NSIS and portable for Windows |
| Updates | electron-updater, from GitHub Releases (ADR-520) |
| Visualizers / skins | butterchurn, only in the `nusic-viz://` frame, with only presets whose licences are clear (ADR-556; none yet); webamp for classic `.wsz` skins (ADR-520) |
| External tools | yt-dlp, ffmpeg + ffprobe, Deno; managed, never bundled |

Package manager: npm with a committed lockfile.

## Architecture in brief

- **Main** owns lifecycle, windows, the IPC router, SQLite (sole writer), settings, secrets, protocols, the network client, the tool manager, jobs and downloads.
- **Engine** is a hidden window that owns all audio, so playback survives UI reloads and close-to-tray.
- **UI** and **mini player** are sandboxed renderers with no Node access. They get track IDs and `nusic-media://` URLs, never file paths.
- **Utility processes** parse tags and analyze audio. A hidden **tasks** renderer decodes images. Untrusted bytes are never decoded in main.
- **Two registries** drive everything: `defineCommand` (palette, shortcuts, tray, CLI, MPRIS, remote) and `defineSetting` (the settings UI is generated from it).

Details: `docs/spec/architecture.md`.

## Conventions

- TypeScript `strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`. No `any`; use `unknown` + zod. No default exports.
- Fallible main-process functions return `Result<T, AppError>`; `AppError.detail` must be safe to show.
- zod at every boundary: IPC, files, network responses, settings, themes, imports.
- No UI strings in code; i18n keys only.
- Styling uses tokens only (Stylelint bans raw colors outside token files). Structural elements carry `data-ui` and `data-state` attributes; these are the public theming API.
- Every user action is a command. Every option is a `defineSetting`.
- Timestamps are integer epoch milliseconds in UTC. Stored paths are relative to their library root with `/` separators.
- Unit tests sit next to code (`*.test.ts`); E2E in `tests/e2e`.
- Virtualize any list that can exceed 200 rows. Batch database writes. No slow synchronous work on main's hot paths.

## Phases

| Phase | Theme | Milestones |
|---|---|---|
| 0 | Foundation, security baseline and spikes | 0.1 scaffold · 0.2 shell · 0.3 persistence · 0.4 design foundation · 0.5 security and packaging · 0.6 spikes S1–S7 |
| 1 | Local library and core playback | 1.1 scanner · 1.2 covers · 1.3 views and search · 1.4 engine and queue · 1.5 now playing and OS controls · 1.6 playlists |
| 2 | Download engine | 2.1 tools · 2.2 one-URL slice · 2.3 jobs and rate budget · 2.4 post-processing · 2.5 import UX · 2.6 Find music · 2.7 errors |
| 3 | Smart import and matching | 3.1 sessions and file adapters · 3.2 matcher · 3.3 review queue · 3.4 Spotify · 3.5 other sources · 3.6 linked playlists · 3.7 history import |
| 4 | Listening experience and library tools | 4.1 gapless and crossfade · 4.2 analysis · 4.3 EQ and output · 4.4 extras · 4.5 smart playlists · 4.6 tag editor · 4.7 lyrics · 4.8 Doctor · 4.9 stats and scrobbling |
| 5 | Desktop integration and power use | 5.1 tray and mini player · 5.2 palette and keys · 5.3 CLI and deep links · 5.4 folders and portability · 5.5 LAN remote · 5.6 integrations · 5.7 backups, updates, privacy |
| 6 | Design system, theming, customization | 6.1 theme engine · 6.2 editor · 6.3 dynamic color · 6.4 custom CSS · 6.5 layout · 6.6 profiles and settings UI |
| 7 | Eye candy and polish | 7.1 Stage view · 7.2 visualizers · 7.3 waveform · 7.4 skins · 7.5 motion · 7.6 onboarding, Rewind, branding |
| 8 | Lab (stretch) | à la carte |

## Non-goals

A streaming-service client; DRM circumvention; video playback; cloud sync; social features; torrent or P2P sharing; a native mobile app; selling or redistributing music; a plugin marketplace; bit-perfect or exclusive-mode output (Web Audio resamples to the device rate, so Nusic does not claim audiophile-grade output).
