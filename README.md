# Nusic

**The new way to listen to music.**

![Nusic's album view: a grid of album covers, a sidebar of views and playlists, and the now-playing bar](docs/images/albums.png)

Nusic is a music player for your computer. It plays the music files you already have, and it makes adding new music as easy as pasting a link.

It's free and open source. Your music stays on your computer, in normal folders, as normal files. Nusic doesn't need an account or an internet connection to play it, and it doesn't track you.

> **Status:** Nusic is still being built. There is no ready-to-install version yet. See [Can I use it yet?](#can-i-use-it-yet)

## What it does

**Plays your music.** Point Nusic at the folders where your music lives. It reads the song titles, artists, albums and covers, and lets you browse by song, album, artist, genre or folder. It plays MP3, AAC/M4A, Opus, Ogg Vorbis, FLAC and WAV. It can also play ALAC, WMA, APE, WavPack and AIFF by converting them on the fly, without touching the original file.

**Brings music in with one paste.** Paste a link from YouTube, YouTube Music, SoundCloud, Bandcamp or the Internet Archive. Nusic downloads the song, fills in the title, artist, album and cover, and files it in your music folder. You can also:

- **Search by name.** Type a song or artist when you don't have a link, listen to a 15-second preview, then download.
- **Bring over a playlist.** Import playlists from Spotify, YouTube Music, Apple Music, Deezer, Last.fm or ListenBrainz, or from a playlist file. Nusic finds each song, skips the ones you already own and downloads the rest. When it isn't sure it has found the right song, it puts it in a list for you to check instead of guessing. (Spotify asks for a little setup: a free developer app on a Premium account. Without Premium, import Spotify's data export file instead.)
- **Keep playlists in sync.** Link an imported playlist and Nusic checks it for new songs while it runs.

**Sounds right.** Songs flow into each other without gaps, and you can crossfade between them. You also get:

- volume leveling so loud and quiet songs match;
- a 10-band equalizer;
- a sleep timer;
- playback speed control;
- hearing protection: an always-on limiter and gentle volume ramps.

**Looks the way you want.** Nusic comes with six themes, including dark, light and high-contrast. You can change every color, font, spacing and panel, or let the colors follow the album art. Press F11 for **Stage**, a full-screen view with large art, scrolling lyrics and music visualizers, including classic Milkdrop ones. The now-playing art can also be drawn as a spinning record, a cassette or a CD, or as a classic Winamp skin (`.wsz`).

![Stage view: large album art centered on a dark background, with the song title, controls and the next song](docs/images/stage.png)

**Helps you look after your library.** Nusic includes:

- smart playlists that fill themselves, such as "loved but not played in six months";
- song ratings and a full listening history;
- lyrics, including ones you time yourself by tapping along;
- a tag editor that can change many songs at once;
- a **Library Doctor** that finds duplicates, missing covers and broken files;
- listening stats and **Rewind**, a private year-in-review.

**Fits into your desktop.** It also has:

- a system tray icon and a small mini player;
- media keys and the system's media controls;
- a command palette (Ctrl+K) and a keyboard shortcut for every action;
- a remote control page you can open on your phone over home Wi-Fi.

## Your files and your privacy

- **Nusic never deletes or changes a file unless you ask it to.** Deleted files go to the trash, and changes to many files at once show a preview first and can be undone.
- **Everything works offline.** Online extras (album details from MusicBrainz, lyrics, trimming non-music parts from videos, scrobbling) are off until you turn them on during setup or in Settings.
- **No tracking, no ads, no accounts.** Nusic sends nothing about you anywhere. A **Network Activity** page lists every connection it makes, so you can check.
- **You can move your library.** A portable library keeps everything in one folder that works on Linux and Windows. You can also back up and restore your settings, themes and playlists.

## A note on downloading

Downloading from sites like YouTube may go against their terms of service, or against copyright law where you live, depending on what you download. Nusic shows this notice the first time you run it. It's meant for building a personal library.

Nusic never downloads audio from Spotify, Apple Music, Tidal or Deezer: it only reads playlist and song names from them. It never gets around copy protection (DRM), and it never shares your music with anyone. The phone remote controls playback on your computer and doesn't stream music.

## Can I use it yet?

**Not as a finished app.** Every planned feature through the last main phase is built and tested, but there's no first release yet. What's left:

- testing the packaged app on real machines;
- a few checks only the project owner can do;
- sorting out the credits for some included visualizer presets.

When a release comes out, it'll be a download you install like any other app.

It's being built for **Linux** (Arch-based distributions on Wayland, including tiling window managers such as Niri and Hyprland) and **Windows 10 and 11**. macOS may work but isn't a focus.

If you're comfortable with a terminal, you can build it yourself today; see [Quick start](#quick-start).

---

## For developers

The rest of this page is for people who want to build, read or work on the code.

### At a glance

- **Electron 45**, TypeScript (strict), React 19, built with electron-vite.
- **Local-first:** SQLite (better-sqlite3 with Drizzle migrations, WAL and FTS5) plus your files on disk. Online services only add information.
- **Hardened Electron:** every renderer is sandboxed with context isolation and its own Content Security Policy. Untrusted bytes (tags, covers, downloads) are never parsed in the main process.
- **Downloads** run through managed yt-dlp, ffmpeg and Deno. Nusic installs them only with your consent, checks each against published checksums and pins it by hash. They are never bundled.
- **Two registries drive the app:**
  - `defineCommand` makes every action reachable from the palette, shortcuts, tray, CLI, MPRIS and the LAN remote.
  - `defineSetting` generates the settings UI.
- **CI** runs on Ubuntu and Windows: typecheck, lint, unit tests, end-to-end tests on the unpackaged and packaged builds, a fuse check and a release smoke test.

### Quick start

You need **Node.js 22 or newer** and npm. On Linux, install **ffmpeg** from your package manager; the test fixtures are generated with it.

```sh
git clone https://github.com/guy5116/nusic.git
cd nusic
npm ci               # install scripts are off (.npmrc, ADR-022)...
npm run setup        # ...so this fetches Electron and builds the native SQLite module for it
npm run gen:fixtures # generated test audio (no copyrighted audio lives in the repo)
npm run dev          # start with hot reload
```

`npm run setup` rebuilds `better-sqlite3` for Electron. On some systems that needs a C/C++ compiler and Python.

On first run, setup walks you through four steps:

1. choose music folders;
2. agree to install the download tools;
3. choose privacy options;
4. pick a theme.

App data lives in Electron's `userData` folder (`~/.config/Nusic` on Linux, `%APPDATA%\Nusic` on Windows). Downloads go to `~/Music/Nusic` by default.

To build installers:

```sh
npm run package      # AppImage, pacman and deb on Linux; NSIS installer and portable exe on Windows → release/release/
npm run smoke        # launch the packaged build with --smoke-test
npm run fuses:check  # assert the Electron fuse settings on the built artifacts
```

Builds are unsigned for now (Windows SmartScreen will warn). AppImage and NSIS installs can check for and install updates from GitHub Releases. pacman and deb installs are left to the package manager.

### How it fits together

```mermaid
flowchart LR
  subgraph R["Sandboxed renderers, no Node"]
    UI["UI window"]
    Mini["Mini player"]
    Viz["nusic-viz:// frames<br/>(Milkdrop, Webamp)"]
  end
  Engine["Engine<br/>hidden window, owns all audio"]
  Tasks["Tasks<br/>hidden window, decodes images"]
  Main["Main process<br/>lifecycle, IPC router, SQLite (sole writer),<br/>settings, secrets, protocols, net client, tools, jobs"]
  Util["Utility processes<br/>scanner, parser, prober, tagger, analyzer"]
  Tools["Child processes<br/>yt-dlp, ffmpeg, ffprobe, Deno"]
  Net["Allowlisted hosts<br/>(docs/spec/services.md)"]
  Phone["Phone browser<br/>(LAN remote, opt-in)"]

  UI <-->|"validated IPC"| Main
  Mini <-->|"validated IPC"| Main
  Engine <-->|"validated IPC"| Main
  UI <-->|"MessagePort"| Engine
  UI -.->|"checked postMessage"| Viz
  Main --> Tasks
  Main --> Util
  Main --> Tools
  Main --> Net
  Phone <-->|"token, local network"| Main
```

- **The engine** is a hidden window that owns all audio through Web Audio. Playback therefore survives UI reloads and close-to-tray. It plays gapless and crossfaded runs by handing off from a media element to decoded buffers scheduled on the audio clock (ADR-008).
- **The UI never sees file paths.** Renderers get track IDs and `nusic-media://` URLs. The protocol handler serves byte ranges and keeps every request inside a library root.
- **Custom protocols:**
  - `nusic-app://` serves the app's pages;
  - `nusic-media://` serves audio, covers and thumbnails;
  - `nusic-viz://` holds the Milkdrop and Webamp frames, the only place `'unsafe-eval'` is allowed;
  - `nusic://` is for deep links, which only fill the import sheet until you confirm.
- **Commands and settings are data.**
  - Each command has an ID and a zod argument schema. An origin table decides which commands the palette, shortcuts, tray, CLI, MPRIS and the remote may each dispatch.
  - Each setting has a scope: app, library or profile. Profiles bundle the profile-scope settings, such as theme, layout and EQ, and can switch on a schedule.

Full detail: [`docs/spec/architecture.md`](docs/spec/architecture.md).

### Security and privacy model

Security rules are non-negotiable in this project; a feature that needs a rule weakened gets recorded as a blocker instead of shipped. Highlights, all in [`docs/spec/security.md`](docs/spec/security.md):

- **Electron:**
  - Every window runs with `sandbox`, `contextIsolation` and no Node integration.
  - Navigation and new windows are blocked, and permissions are denied by default.
  - Each window gets its own CSP.
  - Electron fuses differ between the release and e2e builds, and CI checks them.
- **Network:**
  - `src/main/net` is the only HTTP client.
  - Every host is listed in [`docs/spec/services.md`](docs/spec/services.md) and appears in Network Activity.
  - Renderers can't reach any host: CSP plus a refusing proxy and no UDP, which closes the WebRTC gap (ADR-531).
  - Offline mode stops all outbound traffic.
- **Child processes:**
  - Tools are started only by absolute path, with argument arrays and no shell, in a scrubbed environment.
  - Only the tool manager and the downloads runner may import `child_process`; a lint rule enforces it.
  - Pasted URLs are screened, and private and loopback addresses are refused by default.
- **Secrets:**
  - Tokens are kept in an Electron `safeStorage`-encrypted file.
  - Nothing secret ships in the app. Spotify uses your own Client ID with PKCE, and Last.fm your own key.
  - Logs are redacted, and a test scans them for token patterns.
- **Themes are data, never code:**
  - Theme packs (`.nusictheme`) and custom CSS are validated.
  - Remote `url()` is blocked, and theme packs that animate are refused.
  - Security prompts can't be restyled.
- **No telemetry.**

### Tech stack

| Concern             | Choice                                                                                                      |
| ------------------- | ----------------------------------------------------------------------------------------------------------- |
| Shell and build     | Electron 45, electron-vite, TypeScript 6 (strict, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) |
| UI                  | React 19, React Aria Components, @tanstack/react-virtual, CSS Modules with design tokens, Phosphor icons    |
| State and routing   | Zustand, wouter                                                                                             |
| Data                | better-sqlite3, Drizzle migrations, WAL, FTS5                                                               |
| Tags                | music-metadata (read), taglib-wasm in a utility process (write)                                             |
| Validation and i18n | zod at every boundary, i18next (no UI strings in code)                                                      |
| Visuals             | Butterchurn (Milkdrop presets), Webamp (`.wsz` skins)                                                       |
| Updates             | electron-updater (AppImage and NSIS only)                                                                   |
| Tests               | Vitest (run on Electron's own Node), React Testing Library, fast-check, Playwright `_electron`              |
| Packaging           | electron-builder: AppImage, pacman, deb, NSIS, portable                                                     |

Every dependency outside the approved stack has a one-line justification in [`docs/DECISIONS.md`](docs/DECISIONS.md).

### Repository layout

```
src/
  main/         main process: IPC, database, library, downloads, import, tools, net, security…
  preload/      one minimal preload per window type
  renderer/     the UI (React)
  engine/       the audio engine page
  mini/         the mini player
  tasks/        image decoding, palette extraction, Rewind card rendering
  utility/      scanner, parser, prober, tagger, analyzer processes
  viz/  skin/   sandboxed Milkdrop and Webamp frames
  remote-web/   the LAN remote page served to phones
  shared/       types, zod schemas, constants, i18n strings, theme logic
tests/
  e2e/          Playwright specs against the built app
  fixtures/     fixture generators, fake tools, recorded candidates
scripts/        shot, fixtures, packaging, smoke and fuse checks, perf tools
docs/
  spec/         the specification, one file per area and per phase
  STATUS.md     where the project stands, open decisions, blockers
  DECISIONS.md  architecture decision records (ADRs)
  THEMING.md    the public theming API (data-ui / data-state selectors)
```

### Commands

| Command                                 | Does                                                           |
| --------------------------------------- | -------------------------------------------------------------- |
| `npm run setup`                         | after `npm ci`: Electron binary and native rebuild             |
| `npm run dev`                           | electron-vite dev build with hot reload                        |
| `npm run check`                         | typecheck, ESLint, Stylelint, Prettier check, unit tests       |
| `npm run test` / `npm run test:e2e`     | Vitest / Playwright against the e2e build flavor               |
| `npm run test:net`                      | opt-in tests that hit real sites (never in CI by default)      |
| `npm run shot -- <view>`                | launch the app, open a view, save PNGs to `.artifacts/shots/`  |
| `npm run gen:fixtures`                  | generate audio and hostile-input fixtures                      |
| `npm run gen:library -- --tracks N`     | generate an N-track library for performance tests              |
| `npm run golden:record` / `golden:eval` | record and score the matcher's labeled dataset                 |
| `npm run icons`                         | build every app and tray icon from `resources/brand/nusic.svg` |
| `npm run package` / `package:e2e`       | build the release / e2e flavor                                 |
| `npm run smoke`                         | launch the packaged release build with `--smoke-test`          |
| `npm run fuses:check`                   | assert the fuse settings on built artifacts                    |

### Testing

- **Unit tests** sit next to the code (`*.test.ts`) and run on Electron's own Node, so native modules match.
- **End-to-end tests** drive the real app through Playwright's Electron support, both unpackaged and as the packaged e2e build. They cover window security settings, CSP, protocol behavior and IPC validation, as well as features.
- **Fixtures are generated, never committed.** That includes test audio, hostile inputs (corrupt and oversized covers, disguised files) and a 2,000-track library. Fake `yt-dlp` and `deno` binaries replay recorded output, so tests never touch the network.
- **Performance budgets** (scroll at 20,000 tracks, memory, idle CPU) are measured with scripts in `scripts/` and recorded in [`docs/STATUS.md`](docs/STATUS.md).

### Project status

The work is split into phases, each with milestones and exit criteria in [`docs/spec/`](docs/spec/). Every criterion is labeled:

- `[auto]`: proven by a CI test;
- `[local]`: run on a dev machine;
- `[manual]`: only the maintainer can tick it.

| Phase | Theme                                  | State                                                        |
| ----- | -------------------------------------- | ------------------------------------------------------------ |
| 0     | Foundation, security baseline, spikes  | Built; the packaged-build gate waits on the maintainer       |
| 1     | Local library and core playback        | Built; two performance budgets and manual checks open        |
| 2     | Download engine                        | Built                                                        |
| 3     | Smart import and matching              | Built; the matcher's labeled test set needs sample playlists |
| 4     | Listening experience and library tools | Built                                                        |
| 5     | Desktop integration and power use      | Built                                                        |
| 6     | Design system, theming, customization  | Built; theme snapshot baselines need a CI run                |
| 7     | Eye candy and polish                   | Built                                                        |
| 8     | Lab (stretch)                          | Not started                                                  |

Before a first release, the project still needs:

- a decision on the Milkdrop preset credits;
- the Webamp notices;
- code signing for Windows, if it's distributed.

[`docs/STATUS.md`](docs/STATUS.md) has the live picture: decisions waiting on the maintainer, blockers, manual checks and measurements.

### Working on the code

[`CLAUDE.md`](CLAUDE.md) holds the rules that apply to every change. In short:

- `npm run check` passes and new behavior has tests;
- UI changes are checked with `npm run shot`;
- non-obvious choices get an ADR in [`docs/DECISIONS.md`](docs/DECISIONS.md);
- structural elements carry `data-ui` / `data-state` attributes, the public theming API ([`docs/THEMING.md`](docs/THEMING.md));
- every user action is a command and every option a setting;
- commits follow Conventional Commits, one branch per milestone.

### License

Nusic is free and open source under the [MIT License](LICENSE). Anyone may use, copy, change and share it, or build their own app from it, as long as the copyright notice and license text come along. Third-party packages keep their own licenses; the app's About page lists them.
