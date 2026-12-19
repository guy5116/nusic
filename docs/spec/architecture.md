# Architecture

## 1. Process model

```
┌──────────────────────────────── Main process ────────────────────────────────┐
│ lifecycle · windows · IPC router · command dispatcher · SQLite (sole writer)  │
│ settings · secrets · nusic-app:// nusic-media:// protocols · net client       │
│ tool manager · job scheduler · download manager · import + matcher · services │
└───┬──────────────┬───────────────┬───────────────────┬──────────────┬────────┘
    │ IPC          │ IPC           │ MessagePort       │ IPC          │ fork
┌───▼──────┐  ┌────▼───────┐  ┌────▼──────────────┐ ┌──▼─────────┐ ┌──▼──────────────┐
│ UI       │  │ Mini player│  │ Engine (hidden)   │ │ Tasks      │ │ utilityProcess  │
│ renderer │  │ renderer   │  │ Web Audio graph,  │ │ (hidden,   │ │ scanner,        │
│  └ viz   │◄─┼─ state + ──┼──┤ decks, EQ,        │ │ on demand) │ │ analyzer,       │
│ (iframe) │  │ audio data │  │ analysers         │ │ image work │ │ tagger          │
└──────────┘  └────────────┘  └───────────────────┘ └────────────┘ └─────────────────┘
```

| Process | Role | Trust |
|---|---|---|
| Main | Everything privileged. Never decodes untrusted media or images. | Full |
| UI, mini player | React UI. Sandboxed, no Node, own preload. | Low |
| Engine | Hidden window (`show: false`, `backgroundThrottling: false`, `autoplayPolicy: 'no-user-gesture-required'`). All audio lives here. | Low |
| Tasks | Hidden sandboxed renderer created on demand and destroyed after 60 s idle. Decodes and resizes images (`createImageBitmap` + `OffscreenCanvas`, on the page itself: ADR-057), extracts palettes, and draws Rewind's cards as PNGs from numbers and names (ADR-515). | Low |
| Utility: scanner | Walks folders, parses tags with music-metadata, returns batches. | Medium (no Electron APIs) |
| Utility: analyzer | Drives ffmpeg for loudness, silence and waveform peaks, and ffprobe for a file's chapters (the seek bar's, ADR-481), reading only their text output. Main resolves the tool, sends the job and checks each answer with zod before writing it; the utility vets the file and starts the tool through the downloads runner, so main never forks per track. Started on demand, closed after 60 s idle; restarted with backoff after a crash (ADR-535). | Medium |
| Utility: tagger | Reads and writes tags behind `TagWriter` (ADR-009: taglib-wasm; ADR-127). Started on demand, closed after 60 s idle. | Medium (no Electron APIs) |
| Utility: parser | Reads and parses one playlist file or pasted list (CSV, JSON, XML, M3U, text), then exits (ADR-150). | Medium (no Electron APIs) |
| Viz frame | `nusic-viz://viz` iframe for Butterchurn. No preload, no IPC. | Untrusted |
| Skin frame | `nusic-viz://skin` iframe for Webamp and the user's `.wsz` (ADR-495). No preload, no IPC; transport intents to the UI by `postMessage`. | Untrusted |

Rules:

- Main is the only database writer. Workers return batches; main writes them in transactions.
- better-sqlite3 is synchronous. No single query on main may exceed 16 ms at 50k tracks (assert in perf tests). Queries that can't meet that run on a read-only connection in a worker thread (WAL allows concurrent readers): the database reader, `src/main/db/reader.ts` (ADR-465), answers the Doctor's checks, stats and smart playlists.
- Renderers never receive a filesystem path they can open. They get IDs and `nusic-media://` URLs.

## 2. Origins and dev mode

```ts
// src/main/security/origins.ts
export const APP_ORIGIN = 'nusic-app://nusic';
export function allowedOrigins(): ReadonlySet<string> {
  const set = new Set([APP_ORIGIN]);
  if (!app.isPackaged && process.env.ELECTRON_RENDERER_URL) {
    set.add(new URL(process.env.ELECTRON_RENDERER_URL).origin); // Vite dev server
  }
  return set;
}
```

Every origin check uses `allowedOrigins()`: the IPC sender check, the `nusic-media://` CORS header, and navigation guards. Nothing compares against a hardcoded origin string. Packaged builds never include the dev origin (tested).

## 3. Protocols

Register schemes before `app.ready`.

| Scheme | Privileges | Serves |
|---|---|---|
| `nusic-app` | standard, secure, supportFetchAPI | The built renderer bundles, each with its window's CSP header (see security.md) |
| `nusic-media` | standard, secure, stream, supportFetchAPI, corsEnabled | `track/<id>` audio, `art/<hash>/<size>` thumbnails, `thumb/<sha256>` cached remote thumbnails, `preview/<token>` preview clips |
| `nusic-viz` | standard, secure, supportFetchAPI | The Milkdrop frame (Phase 7): `nusic-viz://viz/` and only the files its page loads, with the frame's CSP (ADR-477). The classic-skin frame: `nusic-viz://skin/`, its page's files and `/skins/<sha256>.wsz` from `userData/skins`, with its own CSP (ADR-495) |

`nusic-media` handler:

1. Resolve the ID to a database row, then to an absolute path. `realpath` it and assert it is inside a registered root (or `userData/covers` for `art`, ADR-056; the app cache for `thumb`, `preview`). A `track` in a format Chromium can't decode is served from its transcode in `userData/cache/fallback`, made on first request (ADR-255). Unknown IDs and escapes return 404.
2. Implement HTTP Range by hand. Parse a single `bytes=` range and open `fs.createReadStream(path, { start, end })`. Return 206 with `Content-Range`, `Accept-Ranges: bytes`, `Content-Length` and the right `Content-Type`. An unsatisfiable range gets 416 with `Content-Range: bytes */<size>`. A multi-range request gets 200 with the full body. HEAD gets the same headers and no body.

   Chromium's media loader only sends open-ended `bytes=N-` requests: one at load, one for the file's tail, and one per seek outside its buffer. It aborts the previous request each time, so a cancelled response body must close its file stream.

   Never serve media through `net.fetch('file://…')`. With a `Range` header it answers 200 without `Content-Range` and returns only the slice (ADR-018).
3. CORS: if the request `Origin` is in `allowedOrigins()`, echo it in `Access-Control-Allow-Origin`, send `Vary: Origin`, and expose `Content-Range`, `Content-Length` and `Accept-Ranges`. The engine sets `crossOrigin = 'anonymous'` on media elements. Without both halves, a `MediaElementAudioSourceNode` outputs zeros and Chromium logs "MediaElementAudioSource outputs zeroes due to CORS access restrictions" (ADR-018).

Remote images (import previews, match candidates) are fetched by main's net client from allowlisted image hosts, capped at 5 MB, checked for image magic bytes, cached under `userData/cache/thumbs` (LRU, 200 MB), and served as `nusic-media://thumb/<sha256>`. Renderers never load remote URLs.

## 4. IPC

One typed contract in `src/shared/ipc/contract.ts`. Requests and events both have zod schemas.

```ts
export const requests = {
  'library.query': {
    input: z.object({
      view: z.enum(['songs', 'albums', 'artists', 'genres']),
      sort: SortSchema, filter: FilterSchema.optional(),
      offset: z.number().int().min(0), limit: z.number().int().min(1).max(500),
    }),
    output: z.object({ rows: z.array(RowSchema), total: z.number().int() }),
  },
  'commands.dispatch': { input: DispatchSchema, output: DispatchResultSchema },
} as const;

export const events = {
  'library.changed': z.object({ kinds: z.array(z.enum(['tracks', 'albums', 'artists', 'playlists'])) }),
  'jobs.progress': JobProgressSchema,
} as const;
```

- Each preload exposes `window.nusic.<domain>.<method>()` and `window.nusic.on(event, cb)` generated from the contract. Never expose `ipcRenderer`.
- Main, for every request: check `event.senderFrame` is the main frame of a known window and its origin is in `allowedOrigins()` → `zod.parse(input)` → handler → sanitized `Result`. Errors carry a code and message key, never a stack or an outside path.
- Each window type has its own allowlist of channels (the engine and tasks windows get a handful).
- Engine ↔ UI use a `MessageChannelMain` pair brokered by main. In sandboxed preloads the port arrives in `ipcRenderer.on(…, e => e.ports)` and is handed to the page with `window.postMessage`; `contextBridge` cannot carry ports.

## 5. Command registry

```ts
defineCommand({
  id: 'playback.toggle',
  titleKey: 'cmd.playback.toggle',
  args: z.object({}),
  target: 'engine',            // 'main' | 'engine' | 'ui'
  when: 'always',              // context expression, see keybindings.md
  needsVisibleUi: false,
});
```

- Metadata (id, title, args, target, `when`) lives in `src/shared/commands.ts`. The handler is registered in the owning process.
- **Main is the dispatcher.** `commands.dispatch(id, args, origin)` validates args, checks the origin's allowlist, then runs the handler locally or forwards it to the engine or UI.
- If a `ui` command arrives while the UI window is closed and `needsVisibleUi` is true, main creates or shows the window first, then forwards. Otherwise it is dropped with a logged reason.
- A main handler receives the origin that passed the allowlist. It checks it only for an argument one origin alone may give (ADR-333).
- The CLI reaches a running Nusic through single-instance forwarding. A second launch sends its own argv as the lock's additional data, because Chromium's forwarded copy moves switches ahead of their values (ADR-330).
- Origins and what they may dispatch:

| Origin | Allowed commands |
|---|---|
| `palette`, `keybinding`, `menu`, `tray` | All |
| `mpris`, `smtc` | `playback.*`, `queue.next/previous`, `player.seek`. Main assigns this origin to MediaSession actions reported by the engine (ADR-007) |
| `cli` | `playback.*`, `queue.*`, `library.play`, `import.openSheet`, `import.chooseFile` (the only origin that may name its file, ADR-333), `window.show` |
| `mini` | `playback.*`, `queue.next/previous`, `player.*`, `window.show`, `mini.*`. Main assigns this origin to everything the mini player window dispatches (ADR-314) |
| `deeplink` | `import.openSheet` only (opens a confirmation; see security.md) |
| `clipboard` | `import.openSheet` only: the opt-in clipboard check (ADR-336) |
| `remote` | `playback.*`, `queue.add/next/previous`; reads are endpoints, not commands (ADR-351) |
| `guest` | `party.request` only; main names the guest from its token (ADR-353) |

## 6. Settings registry

```ts
defineSetting({
  id: 'playback.crossfadeSeconds',
  schema: z.number().min(0).max(12), default: 0,
  scope: 'profile', category: 'playback',
  labelKey: 'set.crossfade.label', descriptionKey: 'set.crossfade.desc',
});
```

| Scope | Stored in | Meaning |
|---|---|---|
| `app` | `userData/settings.json` | This machine: window state, tool paths, network, integrations |
| `profile` | `userData/profiles/<name>.json` | Theme, layout, balance and mono, playback behavior, key bindings. Switchable as a bundle (Phase 6, ADR-430–432) |
| `library` | `meta` table in the library database | Travels with a portable library: naming template, grouping rules |
| `device` | `device_profiles` table | Per audio output device: EQ preset, volume cap (ADR-240, ADR-243) |

Files are written atomically and carry a schema version with migrations. Secrets never go in settings; they live in a `safeStorage`-encrypted file. The settings UI, search, reset-to-default and import/export are generated from this registry.

A setting with a `performanceKey` (the i18n key of what turning it off saves) also shows in the Settings page's Performance section, the one place to make Nusic lighter (ADR-560). It is the same setting there, not a copy.

**Profiles** (phase-6 §6.6). The profile in use is the hidden app setting `profiles.active`; switching rebinds the `profile` scope to another file. A profile is exported and imported as a `.nusicprofile` (`ProfileFileSchema`, `src/shared/profile.ts`), and only `profile`-scope settings that pass their own schemas are ever read from one (`profileSettings`), so a profile never changes app, library or device settings (ADR-430). `profiles.schedule` (app scope) switches at times of day (ADR-432).

## 7. Audio engine

Graph (built in Phase 1 with pass-through placeholders so later phases only add nodes):

```
deck ─► trackGain ─► fade ─┐ (every deck)  preview ┐ (ducks the mix while it plays, ADR-143)
deck ─► trackGain ─► fade ─┴─► mix ─► sleep gain ─┴─► EQ chain ─► balance / mono ─► master gain
                                └─► worklet tap ─► gain 0 ─► destination                        │
                      destination ◄─ ceiling ◄─ safety limiter ◄────────────────────────────────┘
                                 ▲
              analysers (mix freq, left time, right time) tap after the ceiling
```

The EQ chain is a preamp gain and up to 32 biquads, rebuilt only when the filter count or types change (otherwise their values ramp). Balance / mono is a mono stage, a stereo stage, then one gain per side (ADR-244). The ceiling is a `WaveShaperNode`, linear below 0.97, that keeps every sample under 0.99 where the limiter overshoots (ADR-245). Main sends `output.apply { sinkId, eq, balance, mono }` whenever the device, its preset or those settings change; the engine reports its output devices with `output.devices` (ADR-243).

Each deck carries two gain stages before the mix, because two tracks sound together during a crossfade: `trackGain` is the track's normalization gain and `fade` belongs to the transport (crossfades, the handoff ramp). The whole-mix stage after the mix, a pass-through placeholder until 4.4, is the sleep timer's fade (ADR-252); a preview joins after it. Main computes each track's gain (phase-4 §4.2) and sends it with the track, as `gainDb` on the item in `player.load` and in `player.next`'s next item. `player.next` also carries the playing track's gain, which changes mid-track only with a normalization setting; the engine then ramps that deck (ADR-237). The worklet tap is a side branch on the mix: it captures frames for the handoff and reports onsets to tests (ADR-221).

Playback speed (0.5–2×, phase-4 §4.4) is the elements' `playbackRate` with `preservesPitch`. A BufferDeck can't keep the pitch, so a speed other than 1× moves the track back to an element at the same position and no run decodes or hands off until 1× again: gapless joins become the short fallback crossfade meanwhile (ADR-250). An A–B loop is the transport's own: nothing follows while it is set, and a timer seeks back to A at B (ADR-251). Formats Chromium can't decode reach both decks already transcoded, through `nusic-media://` (ADR-255).

```ts
interface Deck {
  readonly kind: 'element' | 'buffer';
  readonly trackGain: GainNode;
  readonly fade: GainNode;
  readonly trackId: number | null;
  readonly playing: boolean;
  readonly position: number;
  readonly duration: number;      // the library's duration_ms when known (ADR-018)
  readonly approximate: boolean;  // position may be off by the format's seek error
  play(when?: number): Promise<void>; // `when` is on the AudioContext clock; only BufferDeck honours it
  pause(): void;
  seek(seconds: number): void;
  onEnded(cb: () => void): void;
}
```

Loading is not on the interface (ADR-225): a MediaElementDeck loads a URL and is reused, while a BufferDeck is built around a buffer the transport has already decoded and is dropped when its track leaves. The transport owns two element decks (the current and a spare preloaded with the next track) and at most two BufferDecks.

**Joins (ADR-220).** Main decides how each track joins the next and sends it with `player.load` (`next`) and, when the queue or a setting changes, `player.next`: the next item, the join (`gapless`, `crossfade` or `cut`), the fade length and the skip-silence offsets (`outAt`, `inAt`, in seconds, from the analyzer's `silence_start_ms` and `silence_end_ms`, ADR-224). The engine joins on its own and reports `advanced`; main then moves the queue without reloading. A `gapless` join that cannot be made sample-exact (over the cap, no handoff, decode failed) becomes a 0.3 s equal-power crossfade (ADR-223).

- **MediaElementDeck:** `<audio>` → `MediaElementAudioSourceNode`. Streams, starts fast, supports pitch-preserving speed. Its timing is not on the audio clock.
- **BufferDeck:** `fetch` + `decodeAudioData` → `AudioBufferSourceNode`. Sample-accurate start. `decodeAudioData` resamples to the context rate and already trims encoder delay and padding from MP3 (Xing/LAME), MP4 (edit list), Opus and Vorbis (ADR-008). Costs memory at the context rate: seconds × rate × channels × 4 bytes (23.0 MB per stereo minute at 48 kHz; a 5-minute track is 115 MB).

**Seek accuracy and duration (ADR-018).** On the MediaElementDeck, `currentTime` reports the requested time after a seek. The audio may be elsewhere, by an amount that stays until the next seek:

| Class | Formats | Error after a seek |
|---|---|---|
| Exact | WAV, FLAC, M4A/AAC, Opus | ≤ 0.2 ms (rarely a 2.7 ms slip under load) |
| Frame | CBR MP3 | ≤ encoder delay + 1 frame (≤ 26 ms) |
| Approximate | VBR MP3 with a Xing/LAME header; Ogg Vorbis | MP3: the Xing TOC's quantization on a jump into unread audio, up to about 1% of the duration on the test fixture, more on files with quiet passages (`spikes/s3/toc.ts` computes a per-file bound). Vorbis: up to 0.5 s, dependent on seek history |
| Unbounded | MP3 without a Xing/VBRI header | The element's `duration` is a bitrate guess (5.6× too long measured), and seeks are off by tens of seconds |

- The deck's `duration` is the library's `duration_ms` whenever it is known, never the element's estimate. The progress bar and MediaSession `setPositionState` use it.
- A BufferDeck is sample-exact. Once a track is on one, its position comes from the buffer. Handoffs happen only within gapless runs, so outside them (single tracks, shuffle, mixed queues) a track stays on the element, and after a seek its position is off by up to its class bound for the rest of the track.
- The element → buffer handoff (below) can trust `el.currentTime` to ±20 ms only for Exact tracks, or before any seek. After a seek on a Frame or Approximate track, the search window is widened by the class bound; if it still misses, the boundary uses the crossfade fallback. After a seek on an Unbounded track, the handoff is skipped for that track and its boundary uses the crossfade fallback. Capture does not start right at a seek: the first MP3 frame after one decodes to silence.

Rules that follow from this:

- A gapless boundary needs **both** tracks on BufferDecks, scheduled on the audio clock (`next.start(prevStart + prevDuration)`).
- **Getting the first track of a run onto a BufferDeck (ADR-008).** Playback always starts on the MediaElementDeck. If the track starts a gapless run and current + next fit the cap, the engine decodes the current track, then the next, in the background. When the current buffer is ready, it hands off from element to buffer mid-track:
  - Capture 2048 frames of the element deck's output through an AudioWorklet tap that reports `currentFrame`.
  - Locate them in the decoded buffer by normalized cross-correlation (±20 ms around the `el.currentTime` estimate, widened after a seek per the seek classes above; accept a peak ≥ 0.9 that is unique, with no lag 50 ms away within 0.02 of it, otherwise retry on a later window; after a seek, at most two misses on audible audio before the element plays on, ADR-591).
  - Start the BufferDeck at a scheduled time T at the matched offset, and ramp element out and buffer in over 10 ms at T.

  The element clock alone is 1–3 ms off, which is not good enough. If no handoff succeeds by 2 s before the end, the boundary uses the crossfade fallback.
- Decoded buffers: at most the current and the next track, budgeted before decoding as duration × context rate × channels × 4 bytes and capped (the engine budgets stereo until `PlayItem` carries channels, then the real size once decoded; a file larger than its length allows isn't decoded, and a decode in flight when the engine died isn't retried, ADR-590) (default 300 MB, the app-scope setting `playback.bufferCapMb`; 0 turns buffers off). A buffer is released when its track ends. Over the cap, skip the handoff and fall back to a short crossfade.
- Nusic does not trim encoder delay or padding itself. Files without gapless metadata (MP3 without a Xing/LAME tag, MP4 without an edit list) play with their codec priming (23–30 ms).
- AudioWorklet modules are bundled files served from `nusic-app://`; the engine CSP (`script-src 'self'`) blocks `blob:` worklets.
- Speed other than 1× with pitch preservation forces the MediaElementDeck and disables gapless while it is active; at 1× again the run hands off as usual (ADR-250).
- Volume uses a perceptual curve (gain = v³). No instant jump larger than 6 dB.
- The preview deck (review-queue and Find-music clips) ducks the main mix; it never enters the queue.

**Analysis data.** While any visualizer is subscribed, the engine posts frames over the port at ≤ 60 Hz: `{ t, rate, freq: Uint8Array(1024), timeL: Uint8Array(1024), timeR: Uint8Array(1024) }` (`rate` is the context's sample rate, so a renderer can place frequencies; `timeL`/`timeR` are each channel's latest 1024 samples). A peer subscribes and unsubscribes with `viz.subscribe` / `viz.unsubscribe` on its port; a new port drops its peer's subscription. Renderers interpolate to the display rate. No subscriber, no frames; and none while paused once the mix has gone silent (ADR-471).

**OS media controls.** Chromium's MediaSession integration provides Linux MPRIS and Windows SMTC (ADR-007); Nusic runs no D-Bus service of its own. The engine sets `navigator.mediaSession.metadata` (artwork as a `data:` URL of the cached cover thumbnail; Chromium ignores `blob:` and custom-scheme artwork), `playbackState` and `setPositionState`, and registers `play`, `pause`, `stop`, `previoustrack`, `nexttrack`, `seekto`, `seekforward` and `seekbackward`. Handlers only report the action to main, which dispatches the command with origin `mpris` (Linux) or `smtc` (Windows, macOS). `seekforward`/`seekbackward` carry no offset and use the Seek −/+ step (5 s, keybindings.md). Because Chromium drops a paused session whose only audio was an `AudioBufferSourceNode`, the engine keeps a **session anchor**: one never-muted `<audio>` element looping silence from a `blob:` URL, routed into the graph, playing and pausing with the transport. MPRIS exposes no Shuffle, LoopStatus or writable Volume, and its bus name is `org.mpris.MediaPlayer2.chromium.instance<pid>`.

## 8. Queue model

State (owned by main, mirrored to the engine and UI):

| Field | Meaning |
|---|---|
| `context` | Where playback came from (album, playlist, search, a view with its sort and filter) plus a frozen array of track IDs captured at play time |
| `order` | The play order over the context: identity, or a shuffled permutation |
| `index` | Position in `order` |
| `manual` | User-queued tracks. "Play next" inserts at the front; "Add to queue" appends |
| `history` | Stack of played tracks |
| `shuffle`, `repeat` | `repeat` is off / all / one |

Behavior:

- **Activating a track in a list** (double-click or Enter) sets `context` to that list as displayed and starts at that track. `manual` is kept (setting: clear it instead).
- **Next track:** head of `manual` if any, otherwise the next item in `order`.
- **Shuffle on:** Fisher–Yates over the context items after the current one; the current track stays. **Shuffle off:** restore original order, continuing after the current track's original position.
- **Repeat all** with shuffle reshuffles each cycle and never plays the same track twice in a row. **Repeat one** repeats until the user presses next.
- **Previous:** more than 3 s in, restart the track; otherwise pop `history`.
- **Up Next panel** shows `manual` first, then upcoming `order`. Reordering or removing there edits those arrays directly.
- **End of context** with repeat off: stop and keep the last track loaded, paused at 0.
- **Persistence:** save state on every change and the position every 5 s. On launch restore everything, always **paused**.
- A track removed from the library is dropped from `manual` and `order`; if it is playing, finish it.

## 9. Jobs

Long work (scans, analysis, downloads, imports, syncs) runs through one scheduler in main: persisted jobs, priorities, per-kind concurrency, pause and resume, and progress events. Downloads add a state machine and a rate budget (phase-2-downloads.md, ytdlp-runner.md). The analyzer prioritizes the playing track and the queue, then recently added, then the rest; its state is each track's `analyzed_mtime`, not a job row, and it runs its own worker pool (ADR-233).

## 10. Failure and recovery

| Failure | Response |
|---|---|
| Engine `render-process-gone` | Recreate it, restore queue and position. If it was playing, resume once. A second crash within 60 s stays paused, skips the track it had loaded and notifies the user; each further crash in a row waits longer (1, 2, 4 s), and after five in a row no engine is made and the user is told to restart (ADR-584). Engine commands sent meanwhile wait for the new engine |
| UI crash | Reload the window. Playback is unaffected |
| Utility process dies | Restart with backoff and requeue the batch. A file in flight during two crashes is marked `scan_error` and skipped |
| Tasks window dies | Recreate on next request; the image in flight is marked failed and falls back to a placeholder |
| `quick_check` fails at startup | Move the database aside, restore the newest backup, rescan to reconcile, tell the user what was restored |
| Uncaught exception in main | Log (redacted), show a native dialog, attempt a clean shutdown |
| Three launch crashes in a row | Offer safe mode (default theme, no custom CSS, integrations off) |

Crash dumps stay local and are off by default. There is no crash reporter upload.

## 11. Text, languages and accessibility

- **Fonts.** Bundled: Fraunces (display), Instrument Sans (UI), JetBrains Mono (numbers), Atkinson Hyperlegible Next (accessibility option). All OFL; ship their license texts. Every font stack ends with script fallbacks (`"Noto Sans CJK JP"`, `"Noto Sans CJK KR"`, `"Noto Sans CJK SC"`, `"Noto Sans Arabic"`, `system-ui`) so non-Latin titles never render as boxes. No font CDNs.
- **Search.** Two FTS5 indexes over the same text: `unicode61 remove_diacritics 2` with prefix indexes for fast word-prefix search, and `trigram` for substring matches and scripts without spaces. Use trigram when the query contains CJK or is at least 3 characters and the prefix index returns nothing.
- **Sorting.** `sort_key` columns hold NFKD-normalized, diacritic-stripped, lowercased text with an optional leading-article strip. Tag-provided sort names win. Non-Latin text sorts after Latin by code point.
- **Accessibility baseline (all phases).** Every control reachable by keyboard with a visible focus ring. React Aria Components supply ARIA semantics for controls. `VirtualTable` (ADR-010) implements the grid pattern itself:
  - `grid` with `aria-rowcount` (rows + 1 header row), `aria-colcount` and `aria-multiselectable`;
  - rows with `aria-rowindex` (the header row is 1) and `aria-selected`;
  - a `rowheader` cell for the title;
  - `aria-sort` on the sorted column header;
  - announcements in the polite live region for the selection count ("N items selected") and sort changes.

  Track changes announce through a polite live region. Text contrast meets WCAG AA in built-in themes. `prefers-reduced-motion` is honored.

## 12. Repository layout

```
nusic/
├─ CLAUDE.md
├─ .claude/agents/phase-reviewer.md
├─ docs/            STATUS.md · DECISIONS.md · THEMING.md · spec/
├─ electron.vite.config.ts · electron-builder.yml · package.json
├─ spikes/                    # throwaway spike code (0.6); never imported by src/
├─ src/
│  ├─ main/
│  │  ├─ index.ts             # lifecycle, single-instance lock, argv → commands
│  │  ├─ windows/             # ui, engine, mini, tasks
│  │  ├─ ipc/                 # router + per-domain handlers
│  │  ├─ commands/            # dispatcher + main-target handlers
│  │  ├─ security/            # origins, csp, permissions, navigation guards, protocols
│  │  ├─ db/                  # drizzle schema, migrations, repositories, backups
│  │  ├─ library/             # scan orchestration, watcher, missing-file logic
│  │  ├─ player/              # queue state, session persistence, media controls
│  │  ├─ downloads/           # scheduler, state machine, runner, pipeline steps
│  │  ├─ import/              # source adapters, sessions, matcher
│  │  ├─ tags/                # TagWriter interface + the client that drives the tagger utility (ADR-009)
│  │  ├─ tools/               # managed binaries: install, verify, update, rollback
│  │  ├─ net/                 # the only HTTP client: allowlist, timeouts, activity log; the LAN remote's listener (ADR-350)
│  │  ├─ services/            # musicbrainz, coverart, lrclib, scrobblers, discord
│  │  ├─ remote/              # LAN remote: devices, pairing, party mode (Phase 5)
│  │  └─ util/                # paths, logger, result types
│  ├─ utility/                # scanner.ts, analyzer.ts, tagger.ts, parser.ts
│  ├─ preload/                # ui.ts, mini.ts, engine.ts, tasks.ts (separate, minimal)
│  ├─ engine/                 # audio engine, no React
│  ├─ tasks/                  # image worker page
│  ├─ renderer/               # React UI: app/ views/ components/ stores/ theme/ i18n/
│  ├─ viz/                    # sandboxed visualizer page (Phase 7)
│  ├─ skin/                   # classic-skin frame: Webamp in a nusic-viz://skin iframe, no preload or IPC (7.4, ADR-495)
│  ├─ remote-web/             # LAN remote page (Phase 5)
│  └─ shared/                 # constants, ipc contract, commands, settings, schemas, types, path sanitizer
├─ resources/                 # fonts/ icons/ themes/ licenses/
├─ scripts/                   # gen-fixtures, gen-library, shot, golden, fuses-check
└─ tests/                     # e2e/ fixtures/ (generated audio, hostile inputs, matching golden set)
```
