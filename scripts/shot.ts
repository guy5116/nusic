// npm run shot -- <view>... [--theme <id>] [--scheme light|dark] [--size 1440x900]
//   [--library <dir> | --no-library]
//   [--play <trackId>|art|bare] [--search <query>] [--playlists <n>] [--find <query>] [--palette <query>]
//   [--playlist-file [--start]] [--edit <n>] [--mini strip,art,text] [--smart] [--review <n>]
//   [--theme-editor <token>] [--lyrics panel|edit] [--art-color accent|surfaces]
//   [--desktop-palette <file>] [--desktop-palette-dialog] [--custom-css <file>|hostile]
//   [--safe-mode] [--suffix <name>] [--plays <n>] [--doctor <check>[+preview|+spectrum]]
//   [--watch] [--manifest] [--spotify off|waiting|connected] [--sources] [--set <id>=<json>]...
//   [--panel queue|lyrics] [--song-menu] [--stage on|idle] [--stage-lyrics <seconds>]
//   [--reduced-motion] [--follow] [--source] [--remote on|pair|phone]
//   [--viz gated|alternate|random|tone|music] [--waveform <seconds> [--seek-hover <0–1>]]
//   [--motion album|queue|notice|glow|skeleton [--at <0–1>]] [--classic-skin] [--onboarding]
//   [--rewind-cards]
// Launches the app with the generated library (testing.md §7), opens each view and writes PNGs to
// .artifacts/shots/. The library defaults to tests/fixtures/generated/library-2000 when present.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { ElectronApplication, Page } from '@playwright/test';
import type { VizSignal } from '../src/shared/engine-protocol';
import { ONBOARDING_STEPS } from '../src/shared/onboarding';
import { MINI_LAYOUTS, MINI_SIZES, type MiniLayout } from '../src/shared/windows';
import { launch, uiWindow, windowByUrl } from '../tests/e2e/launch';
import { testSkin } from '../tests/e2e/wsz';
import { reviewPages } from '../tests/fixtures/candidates';
import { doctorLibrary, GONE } from '../tests/fixtures/doctor';
import {
  installFakeDeno,
  installFakeYtdlp,
  provideFfmpeg,
} from '../tests/fixtures/fake-tools/install';
import { extendedRow, listenLine } from '../tests/fixtures/history';
import { hostileCss } from '../tests/fixtures/hostile';
import { csv, songs } from '../tests/fixtures/playlists';
import { seedPlays } from '../tests/fixtures/plays';
import { installFakeSources, LB_LISTS, LB_TOKEN } from '../tests/fixtures/sources';
import { answerCallback, CLIENT_ID, installFakeSpotify } from '../tests/fixtures/spotify';
import { WAVE_TITLE, waveformSong } from '../tests/fixtures/waveform';

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    /** A theme ID (src/shared/theme/builtin), switched through `view.setTheme`. */
    theme: { type: 'string' },
    /** The system's light or dark preference, for Follow System. */
    scheme: { type: 'string' },
    size: { type: 'string', default: '1440x900' },
    'user-data': { type: 'string' },
    library: { type: 'string' },
    'no-library': { type: 'boolean', default: false },
    /** Plays this library track first, so the now-playing bar has something to show. */
    play: { type: 'string' },
    /** Typed into the search field first (the `search` view shows its results). */
    search: { type: 'string' },
    /** Makes this many playlists of library songs first (`playlist/1` shows the first). */
    playlists: { type: 'string' },
    /** Opens the import sheet with this link waiting on its card ('' for an empty sheet). */
    import: { type: 'string' },
    /**
     * Searches Find music for this query with the fake yt-dlp (its captured search, ADR-144); the
     * `find` view shows the results. Their thumbnails are fetched from YouTube's image host.
     */
    find: { type: 'string' },
    /** Opens the command palette and types this into it ('' for none). */
    palette: { type: 'string' },
    /**
     * Reads a CSV of library songs and made-up ones into an import draft (the `imports` view shows
     * it); with --start, imports it (`playlist/1` shows its ghost rows).
     */
    'playlist-file': { type: 'boolean', default: false },
    start: { type: 'boolean', default: false },
    /**
     * Selects the view's first n songs and opens the tag editor; a second PNG (`-preview`) shows
     * its preview after an UPPER CASE fix and a new album name.
     */
    edit: { type: 'string' },
    /**
     * Opens the mini player and writes one PNG per layout (`mini-<layout>`), at its own size;
     * the art layout also as `-hover`, with its controls showing.
     */
    mini: { type: 'string' },
    /**
     * Opens the rule editor of the smart playlist the view shows (`playlist/<id>`), or a new one
     * on any other view, and adds a group with a second rule, so nesting shows.
     */
    smart: { type: 'boolean', default: false },
    /**
     * Imports n made-up songs and looks for them with the fake yt-dlp, answering from synthetic
     * candidates (tests/fixtures/candidates.ts), so the `review` view has songs to review.
     */
    review: { type: 'string' },
    /** Opens the theme editor on the theme showing, with this color token's sliders open (`accent`). */
    'theme-editor': { type: 'string' },
    /**
     * `panel` opens the lyrics panel a few seconds into the playing song (use with --play);
     * `edit` opens the tap-to-sync editor and taps three lines.
     */
    lyrics: { type: 'string' },
    /** Album-art color for the theme showing (6.3): `accent` or `surfaces`. Use with --play. */
    'art-color': { type: 'string' },
    /** Syncs this palette file (pywal's colors.json, say) through the real command (6.3). */
    'desktop-palette': { type: 'string' },
    /** Opens the desktop palette dialog. */
    'desktop-palette-dialog': { type: 'boolean', default: false },
    /** Uses this stylesheet through the real command (6.4); `hostile` is tests/fixtures/hostile.ts's. */
    'custom-css': { type: 'string' },
    /** Starts in safe mode (6.4). */
    'safe-mode': { type: 'boolean', default: false },
    /** Added to each PNG's name, to keep shots of the same view apart (two covers, say). */
    suffix: { type: 'string', default: '' },
    /** Writes a generated history of about n plays over the library (the `stats` view shows it). */
    plays: { type: 'string' },
    /**
     * Adds a library with one of each problem the Library Doctor finds (tests/fixtures/doctor.ts)
     * and waits for its checks; the `doctor` view opens this check. `+preview` opens its fix's
     * preview, `+spectrum` the first spectrogram.
     */
    doctor: { type: 'string' },
    /** Opens the first song's menu: a song table's row, or the Stats page's first top song. */
    'song-menu': { type: 'boolean', default: false },
    /** Watches a new folder and drops two generated songs into it, so they are offered (5.4). */
    watch: { type: 'boolean', default: false },
    /** Opens a small library manifest, so Sync and export shows its preview (5.4). */
    manifest: { type: 'boolean', default: false },
    /** Imports a generated listening-history export (3.7); the `stats` view scrolls to it. */
    history: { type: 'boolean', default: false },
    /**
     * Opens the Spotify card (`imports` view) against the fake Web API (tests/fixtures/spotify.ts):
     * `off` asks for a Client ID; `waiting` has one sent; `connected` signs in and picks two
     * playlists.
     */
    spotify: { type: 'string' },
    /**
     * Shows the other sources' cards (`imports` view, 3.5) against fake Deezer and ListenBrainz
     * APIs (tests/fixtures/sources.ts), with ListenBrainz connected and two playlists picked.
     */
    sources: { type: 'boolean', default: false },
    /**
     * Sets a setting before the views open (`--set layout.barPreset='"minimal"'`), repeatable.
     * An app-scope window setting (`window.titlebar`, `window.backdrop`) is written to the
     * profile's settings.json before launch, since the window is made with it (ADR-425).
     */
    set: { type: 'string', multiple: true, default: [] },
    /** Opens Up Next or the lyrics in the panel (use --set layout.panels for its place). */
    panel: { type: 'string' },
    /**
     * Opens Stage view over the view (7.1); `idle` waits until its controls hide. Use with --play.
     */
    stage: { type: 'string' },
    /**
     * Gives the playing song synced lyrics, some lines timed word by word, then pauses Stage at
     * this second of it (the generated songs are about 2 s long).
     */
    'stage-lyrics': { type: 'string' },
    /** The system's reduced-motion preference. */
    'reduced-motion': { type: 'boolean', default: false },
    /** Shoots each first-run onboarding step (7.6) over the first view, `onboarding-<step>`. */
    onboarding: { type: 'boolean', default: false },
    /** Saves Rewind's cards as PNGs (7.6), as the export draws them, into rewind-cards/. */
    'rewind-cards': { type: 'boolean', default: false },
    /**
     * Adds a generated 90 s song with chapters (tests/fixtures/waveform.ts), plays it and pauses
     * at this second once its waveform shows (7.3); `--seek-hover <0–1>` then points at the bar.
     */
    waveform: { type: 'string' },
    'seek-hover': { type: 'string' },
    /**
     * Follows a channel through the fake yt-dlp and checks it once, so its playlist
     * (`playlist/<n>`) shows its link and two new uploads (3.6).
     */
    follow: { type: 'boolean', default: false },
    /** Downloads one song through the fake yt-dlp and opens where it came from (3.6). */
    source: { type: 'boolean', default: false },
    /**
     * Turns the LAN remote on over loopback (5.5) with a phone and a guest paired and a request
     * waiting (`remote` view); `pair` leaves the pairing code open; `phone` also shoots the page a
     * phone loads, at 390x844, playing --play's track.
     */
    remote: { type: 'string' },
    /** Drives the visualizers with a made-up signal (7.2); choose one with --set visualizer.*. */
    viz: { type: 'string' },
    /**
     * Catches a motion of 7.5 part way, every running animation held at --at of its length (0.5):
     * `album` opens the view's first album with a cover (albums view); `queue` moves the first of
     * five queued songs down (opens Up Next); `notice` shows a notice as an older one goes;
     * `glow` turns the beat glow on over a made-up song (use --play); `skeleton` holds back the
     * album page's data, so its skeleton shows (album/<id> view).
     */
    motion: { type: 'string' },
    at: { type: 'string', default: '0.5' },
    /** Imports the generated Winamp skin (tests/e2e/wsz.ts) as the Classic skin (7.4). */
    'classic-skin': { type: 'boolean', default: false },
  },
});
const sets = values.set.map((s) => {
  const at = s.indexOf('=');
  if (at < 1) throw new Error('--set must look like <id>=<json>');
  return [s.slice(0, at), JSON.parse(s.slice(at + 1)) as unknown] as const;
});
const windowSets = sets.filter(([id]) => id.startsWith('window.'));
const views = positionals.length > 0 ? positionals : ['shell'];
const [width, height] = values.size.split('x').map(Number);
if (!width || !height) throw new Error('--size must look like 1440x900');

const outDir = join(import.meta.dirname, '../.artifacts/shots');
mkdirSync(outDir, { recursive: true });
const defaultLibrary = join(import.meta.dirname, '../tests/fixtures/generated/library-2000');
const doctorDir =
  values.doctor === undefined ? undefined : mkdtempSync(join(tmpdir(), 'nusic-shot-doctor-'));
if (doctorDir) doctorLibrary(doctorDir);
const library = values['no-library']
  ? undefined
  : (doctorDir ?? values.library ?? (existsSync(defaultLibrary) ? defaultLibrary : undefined));

/** Adds `dir` as a watched folder through the real command and waits for its first scan. */
async function addLibrary(app: ElectronApplication, ui: Page, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, dir);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  for (const deadline = Date.now() + 60_000; Date.now() < deadline;) {
    const r = await ui.evaluate(() => window.nusic.library.roots({}));
    if (r.ok && r.value.roots.every((x) => x.lastScan !== null && x.scan === null)) return;
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('library scan did not finish within 60 s');
}

/** The next open dialog answers `path`. */
const answerOpen = (app: ElectronApplication, path: string): Promise<void> =>
  app.evaluate(({ dialog }, p) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [p] });
  }, path);

/** Watches a new folder, then drops two songs into it and waits until both are offered. */
async function watchShot(app: ElectronApplication, ui: Page): Promise<void> {
  const dir = join(mkdtempSync(join(tmpdir(), 'nusic-shot-watch-')), 'Downloads');
  mkdirSync(dir);
  await answerOpen(app, dir);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'watch.addFolder', args: {}, origin: 'menu' }),
  );
  const audio = join(import.meta.dirname, '../tests/fixtures/generated/audio');
  copyFileSync(join(audio, 'sine-cbr.mp3'), join(dir, 'Song of Tests (Official Audio).mp3'));
  copyFileSync(join(audio, 'sine.flac'), join(dir, 'maple-leaf-rag.flac'));
  for (const deadline = Date.now() + 30_000; Date.now() < deadline;) {
    const r = await ui.evaluate(() => window.nusic.portability.state({}));
    if (r.ok && r.value.watch.offers.length === 2) return;
    await new Promise((res) => setTimeout(res, 200));
  }
  throw new Error('the watch folder offered nothing within 30 s');
}

/** Imports a generated export folder of Spotify and ListenBrainz history over the library. */
async function historyShot(app: ElectronApplication, ui: Page): Promise<void> {
  const rows = await ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const r = await window.nusic.library.rows({ ids: list.ok ? list.value.ids.slice(0, 500) : [] });
    const tagged = r.ok ? r.value.rows.filter((x) => x.artist !== '').slice(0, 30) : [];
    return tagged.map((x) => ({ title: x.title, artist: x.artist }));
  });
  const at = (i: number) => {
    const s = i % 6 === 0 ? undefined : rows[i % Math.max(1, rows.length)];
    return s ?? { title: `Old Favourite ${String(i % 4)}`, artist: 'Gone Band' };
  };
  const dir = join(mkdtempSync(join(tmpdir(), 'nusic-shot-history-')), 'my_spotify_data');
  mkdirSync(dir);
  const now = Date.now();
  writeFileSync(
    join(dir, 'Streaming_History_Audio_2026.json'),
    JSON.stringify(
      Array.from({ length: 400 }, (_, i) =>
        extendedRow({
          ts: new Date(now - (i + 1) * 5_400_000).toISOString(),
          ms: 180_000,
          track: at(i).title,
          artist: at(i).artist,
        }),
      ),
    ),
  );
  writeFileSync(
    join(dir, 'listens.jsonl'),
    Array.from({ length: 60 }, (_, i) => {
      const { title, artist } = at(i + 1);
      return listenLine({ at: now - 30 * 86_400_000 - i * 7_200_000, track: title, artist });
    }).join('\n'),
  );
  await answerOpen(app, dir);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'history.chooseFiles', args: {}, origin: 'menu' }),
  );
}

/** Opens a small manifest of downloads, so Sync and export shows its preview. */
async function manifestShot(app: ElectronApplication, ui: Page): Promise<void> {
  const file = join(mkdtempSync(join(tmpdir(), 'nusic-shot-manifest-')), 'nusic-manifest.json');
  const track = (id: number, title: string, host: string) => ({
    id,
    sources: [
      { kind: 'other', id: `shot${String(id)}`, url: `https://${host}/details/shot-${String(id)}` },
    ],
    title,
    artists: ['Nusic Test Band'],
    album: null,
    albumArtist: null,
    trackNo: null,
    discNo: null,
    year: null,
    genres: [],
    durationMs: 180_000,
    isrc: null,
  });
  writeFileSync(
    file,
    JSON.stringify({
      format: 'nusic-manifest',
      version: 1,
      exportedAt: Date.now(),
      tracks: [
        track(1, 'Song of Tests', 'archive.org'),
        track(2, 'Maple Leaf Rag', 'archive.org'),
        track(3, 'Night Drive', 'soundcloud.com'),
      ],
      playlists: [{ name: 'Road Trip', tracks: [1, 2, 3] }],
    }),
  );
  await answerOpen(app, file);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'manifest.open', args: {}, origin: 'menu' }),
  );
}

/** --follow and --source: a followed channel checked once; a downloaded song's provenance. */
async function linkedShot(app: ElectronApplication, ui: Page): Promise<void> {
  const music = mkdtempSync(join(tmpdir(), 'nusic-shot-music-'));
  await app.evaluate(({ app: a, dialog }, dir) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    const dns = process.getBuiltinModule('node:dns/promises');
    dns.lookup = (() =>
      Promise.resolve([{ address: '207.241.224.2', family: 4 }])) as unknown as typeof dns.lookup;
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
    a.setPath('music', dir);
  }, music);
  const run = (id: string, args: unknown) =>
    ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);
  if (values.follow) {
    await run('import.follow', { url: 'https://www.youtube.com/@nusic-linked' });
    const r = await ui.evaluate(() => window.nusic.playlists.list({}));
    const id = r.ok ? r.value.playlists.at(-1)?.id : undefined;
    if (id !== undefined) await run('playlist.checkLink', { id });
  }
  if (values.source) {
    await run('library.addFolder', { mode: 'managed' });
    const url = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';
    await run('downloads.start', { url });
    for (const deadline = Date.now() + 60_000; ;) {
      if (Date.now() > deadline) throw new Error('the download did not finish in 60 s');
      await new Promise((res) => setTimeout(res, 500));
      const r = await ui.evaluate(() => window.nusic.downloads.list({}));
      const job = r.ok ? r.value.jobs[0] : undefined;
      if (job?.status === 'done' && job.trackId !== null) {
        await run('track.showSource', { trackId: job.trackId });
        await ui.locator('[data-ui="source-facts"]').waitFor();
        return;
      }
    }
  }
}

// --find and --review install the fake yt-dlp, which would replace a real profile's managed one.
const linked = values.follow || values.source;
const fake = values.find !== undefined || values.review !== undefined || linked;
if (fake && values['user-data'])
  throw new Error(
    '--find, --review, --follow and --source make their own profile; leave out --user-data',
  );
const userData =
  values['user-data'] ??
  (fake || windowSets.length > 0 ? mkdtempSync(join(tmpdir(), 'nusic-shot-')) : undefined);
if (fake && userData) await installFakeYtdlp(userData);
if (linked && userData) {
  await installFakeDeno(userData);
  await provideFfmpeg(userData);
}
if (windowSets.length > 0 && userData) {
  // Merged into the profile's own settings, if it has any.
  const file = join(userData, 'settings.json');
  const had = existsSync(file)
    ? (JSON.parse(readFileSync(file, 'utf8')) as { values?: Record<string, unknown> }).values
    : {};
  writeFileSync(
    file,
    JSON.stringify({ schemaVersion: 1, values: { ...had, ...Object.fromEntries(windowSets) } }),
  );
}
const app = await launch({
  ...(userData ? { userData } : {}),
  ...(values['safe-mode'] ? { args: ['--safe-mode'] } : {}),
  env: { NUSIC_SHOT: '1' },
});
try {
  const page = await uiWindow(app);
  await page.setViewportSize({ width, height });
  if (values.scheme === 'light' || values.scheme === 'dark')
    await page.emulateMedia({ colorScheme: values.scheme });
  if (values['reduced-motion']) await page.emulateMedia({ reducedMotion: 'reduce' });
  if (values.viz)
    await page.evaluate((s) => {
      window.nusicVizDebug.drive(s as VizSignal);
    }, values.viz);
  if (values.theme) {
    await page.evaluate(
      (id) => window.nusic.commands.dispatch({ id: 'view.setTheme', args: { id }, origin: 'menu' }),
      values.theme,
    );
    await page.waitForFunction((id) => document.documentElement.dataset.theme === id, values.theme);
  }
  if (library) await addLibrary(app, page, library);
  for (const [id, value] of sets.filter(([x]) => !x.startsWith('window.'))) {
    const r = await page.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
      id,
      value,
    ] as const);
    if (!r.ok) throw new Error(`--set ${id}: ${r.error.code}`);
  }
  if (values['classic-skin']) {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-shot-skin-')), 'Test.wsz');
    writeFileSync(file, testSkin());
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    }, file);
    const r = await page.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'skin.import', args: {}, origin: 'menu' }),
    );
    if (!r.ok) throw new Error(`--classic-skin: ${r.error.code}`);
  }
  if (values['art-color']) {
    await page.evaluate(
      (strength) =>
        window.nusic.commands.dispatch({
          id: 'view.setArtColor',
          args: { strength },
          origin: 'menu',
        }),
      values['art-color'],
    );
  }
  if (values['desktop-palette']) {
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    }, values['desktop-palette']);
    await page.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'theme.chooseDesktopPalette',
        args: {},
        origin: 'menu',
      }),
    );
  }
  if (values['custom-css']) {
    let file = values['custom-css'];
    if (file === 'hostile') {
      file = join(mkdtempSync(join(tmpdir(), 'nusic-shot-css-')), 'hostile.css');
      writeFileSync(file, hostileCss);
    }
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    }, file);
    await page.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'theme.chooseCustomCss', args: {}, origin: 'menu' }),
    );
  }
  if (linked) await linkedShot(app, page);
  if (values['desktop-palette-dialog']) {
    await page.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'theme.desktopPalette', args: {}, origin: 'menu' }),
    );
  }
  if (values.plays) await seedPlays(app, page, Number(values.plays));
  if (doctorDir) await doctorReady(page, doctorDir);
  if (values.watch) await watchShot(app, page);
  if (values.manifest) await manifestShot(app, page);
  if (values.history) await historyShot(app, page);
  if (values.spotify !== undefined) await installFakeSpotify(app);
  if (values.sources) await installFakeSources(app);
  if (values.play) {
    // `art`: the first song with a cover, so art-led looks have something to show; `bare`: the
    // first without one.
    const trackId =
      values.play === 'art' || values.play === 'bare'
        ? await page.evaluate(async (art) => {
            const list = await window.nusic.library.list({
              source: { kind: 'all', sort: { by: 'album', desc: false } },
            });
            const ids = list.ok ? list.value.ids.slice(0, 500) : [];
            const rows = await window.nusic.library.rows({ ids });
            const row = rows.ok ? rows.value.rows.find((r) => (r.art !== null) === art) : undefined;
            return row?.id ?? 1;
          }, values.play === 'art')
        : Number(values.play);
    await page.evaluate(
      (id) =>
        window.nusic.commands.dispatch({
          id: 'playback.playTrack',
          args: { trackId: id },
          origin: 'menu',
        }),
      trackId,
    );
  }
  if (values.waveform !== undefined) await waveformShot(app, page, Number(values.waveform));
  for (let i = 1; i <= Number(values.playlists ?? 0); i++) {
    await page.evaluate(async (n) => {
      const sort = { by: 'title', desc: false } as const;
      const r = await window.nusic.library.list({ source: { kind: 'all', sort } });
      const ids = r.ok ? r.value.ids : [];
      await window.nusic.commands.dispatch({
        id: 'playlist.create',
        args: { name: `Playlist ${String(n)}`, trackIds: ids.slice(n * 7, n * 7 + 12 * n) },
        origin: 'menu',
      });
    }, i);
  }
  if (values['playlist-file']) {
    const rows = await page.evaluate(async () => {
      const sort = { by: 'title', desc: false } as const;
      const r = await window.nusic.library.list({ source: { kind: 'all', sort } });
      const got = await window.nusic.library.rows({ ids: r.ok ? r.value.ids.slice(200, 260) : [] });
      return got.ok ? got.value.rows.filter((x) => x.artist).slice(0, 10) : [];
    });
    const made = [
      { title: 'Paper Lantern', artist: 'Nobody Known', album: 'Unreleased' },
      { title: 'Velvet Orbit', artist: 'Low Tide', album: 'Dunes' },
      { title: 'Golden Harbor (Live)', artist: 'Kite Club', album: '' },
    ];
    const songs = [
      ...rows.slice(0, 3),
      made[0],
      ...rows.slice(3, 7),
      made[1],
      made[2],
      ...rows.slice(7),
    ];
    const q = (v: string): string => `"${v.replaceAll('"', '""')}"`;
    const csv = [
      'Track Name,Artist Name(s),Album Name',
      ...songs.map((x) => (x ? [x.title, x.artist, x.album].map(q).join(',') : '')),
    ].join('\r\n');
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-shot-')), 'Road Trip.csv');
    writeFileSync(file, csv);
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    }, file);
    await page.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'import.chooseFile', args: {}, origin: 'menu' }),
    );
    if (values.start) {
      const listed = await page.evaluate(() => window.nusic.imports.list({}));
      const token = listed.ok ? listed.value.draft?.token : undefined;
      await page.evaluate(
        (t) =>
          window.nusic.commands.dispatch({
            id: 'import.start',
            args: { token: t },
            origin: 'menu',
          }),
        token,
      );
      await page.waitForTimeout(500);
    }
  }
  if (values.review !== undefined && userData) {
    const list = songs(Number(values.review), 5);
    mkdirSync(join(userData, 'toolhome'), { recursive: true });
    writeFileSync(join(userData, 'toolhome', 'searches.json'), JSON.stringify(reviewPages(list)));
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-shot-')), 'Night Drive.csv');
    writeFileSync(file, csv(list));
    await app.evaluate(({ dialog }, f) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    }, file);
    await page.evaluate(async () => {
      // Two or three searches a song: the burst of the highest hourly limit covers 8 songs.
      await window.nusic.settings.set({ id: 'downloads.hourlyLimit', value: 300 });
      await window.nusic.commands.dispatch({ id: 'import.chooseFile', args: {}, origin: 'menu' });
      const listed = await window.nusic.imports.list({});
      const token = listed.ok ? listed.value.draft?.token : undefined;
      await window.nusic.commands.dispatch({
        id: 'import.start',
        args: { token, search: true },
        origin: 'menu',
      });
    });
    for (let done = false, deadline = Date.now() + 120_000; !done;) {
      if (Date.now() > deadline) throw new Error('the import’s searches did not finish in 120 s');
      await new Promise((res) => setTimeout(res, 500));
      const r = await page.evaluate(() => window.nusic.imports.list({}));
      done = r.ok && r.value.sessions[0]?.status === 'done';
    }
  }
  if (values.search !== undefined) {
    await page.evaluate(
      (query) =>
        window.nusic.commands.dispatch({ id: 'nav.search', args: { query }, origin: 'menu' }),
      values.search,
    );
  }
  if (values.find !== undefined) {
    await page.evaluate(() => {
      window.location.hash = '#/find';
    });
    await page.locator('[data-ui="find-field"] input').fill(values.find);
    await page.keyboard.press('Enter');
    await page.waitForSelector('[data-ui="find-card"]');
    await page.waitForTimeout(3000); // the thumbnails
  }
  if (values.mini !== undefined) await miniShots(app, page, values.mini.split(','));
  if (values.onboarding)
    for (const step of ONBOARDING_STEPS) {
      await page.evaluate(
        (v) => window.nusic.settings.set({ id: 'onboarding.step', value: v }),
        step,
      );
      await page.waitForSelector(`[data-ui="onboarding"][data-state="${step}"]`);
      await page.waitForTimeout(600);
      const file = join(
        outDir,
        `onboarding-${step}${values.theme ? `-${values.theme}` : ''}-${String(width)}x${String(height)}.png`,
      );
      await page.screenshot({ path: file });
      console.log(file);
    }
  if (values.onboarding)
    await page.evaluate(() => window.nusic.settings.set({ id: 'onboarding.step', value: 'done' }));
  if (values['rewind-cards']) {
    const dir = join(outDir, 'rewind-cards');
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    await app.evaluate(({ dialog }, d) => {
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [d] });
    }, dir);
    await page.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'rewind.export', args: {}, origin: 'menu' }),
    );
    console.log(dir);
  }
  for (const view of values.mini === undefined ? views : []) {
    await page.evaluate((v) => {
      window.location.hash = v === 'shell' ? '#/' : `#/${v}`;
    }, view);
    if (values.import !== undefined) {
      await page.evaluate(
        (url) =>
          window.nusic.commands.dispatch({
            id: 'import.openSheet',
            args: url ? { url } : {},
            origin: 'palette',
          }),
        values.import,
      );
    }
    if (values.palette !== undefined) {
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'palette.open', args: {}, origin: 'menu' }),
      );
      await page.locator('[data-ui="palette-input"]').fill(values.palette);
    }
    if (values.spotify !== undefined) await spotifyCard(app, page, values.spotify);
    if (values.sources) await sourceCards(page);
    if (values.edit !== undefined) {
      const rows = page.locator('[data-ui="track-row"]');
      await rows.first().click();
      await rows.nth(Math.max(0, Number(values.edit) - 1)).click({ modifiers: ['Shift'] });
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'list.editTags', args: {}, origin: 'menu' }),
      );
      await page.locator('[data-ui="tag-fields"] input').first().waitFor();
    }
    if (values.smart) {
      if (view.startsWith('playlist/')) {
        await page.getByRole('button', { name: 'Playlist actions' }).click();
        await page.getByRole('menuitem', { name: 'Edit rules…' }).click();
      } else {
        await page.evaluate(() =>
          window.nusic.commands.dispatch({ id: 'playlist.newSmart', args: {}, origin: 'menu' }),
        );
      }
      const editor = page.locator('[data-ui="smart-editor"]');
      await editor.getByRole('button', { name: 'Add group' }).first().click();
      const group = editor.locator('[data-ui="smart-group"] [data-ui="smart-group"]').last();
      await group.getByRole('button', { name: 'Add rule' }).click();
      await group.getByRole('textbox', { name: 'Value' }).last().fill('Neon');
    }
    if (values.doctor !== undefined && view === 'doctor') {
      const [check = 'missing', extra] = values.doctor.split('+');
      await page.locator(`[data-ui="doctor-check"][data-check="${check}"]`).click();
      await page.locator('[data-ui="doctor-finding"]').first().waitFor();
      if (extra === 'spectrum') {
        await page.locator('[data-ui="doctor-spectrum-show"]').first().click();
        await page.locator('[data-ui="doctor-spectrum"] img').first().waitFor();
      }
      if (extra === 'preview') {
        await page.locator('[data-ui="doctor-fix"]').click();
        await page.locator('[data-ui="doctor-preview"]').waitFor();
      }
    }
    if (values['theme-editor'] !== undefined) {
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'theme.edit', args: {}, origin: 'menu' }),
      );
      const token = `--${values['theme-editor']}`;
      await page
        .locator(`[data-ui="theme-token"][data-token="${token}"]`)
        .getByRole('button', { name: `Adjust ${token}` })
        .click();
      await page.locator('[data-ui="theme-editor"]').evaluate((el) => {
        el.scrollTop = 0;
      });
    }
    if (values.panel === 'queue' || values.panel === 'lyrics') {
      const id = values.panel === 'queue' ? 'view.toggleQueue' : 'view.toggleLyrics';
      const open = await page.locator('[data-ui="right-panel"]').count();
      if (open === 0)
        await page.evaluate(
          (cmd) => window.nusic.commands.dispatch({ id: cmd, args: {}, origin: 'menu' }),
          id,
        );
      await page.locator('[data-ui="right-panel"]').waitFor();
    }
    if (values.lyrics === 'panel') {
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'view.toggleLyrics', args: {}, origin: 'menu' }),
      );
      await page.locator('[data-ui="lyrics"]').waitFor();
      await page.waitForTimeout(3000); // a few lines in
    }
    if (values.lyrics === 'edit') {
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'lyrics.edit', args: {}, origin: 'menu' }),
      );
      const editor = page.locator('[data-ui="lyrics-editor"]');
      await editor.getByRole('button', { name: 'Start tapping' }).click();
      for (let i = 0; i < 3; i++) {
        await page.waitForTimeout(700);
        await editor.locator('[data-ui="lyrics-tap"]').click();
      }
    }
    if (values['song-menu']) {
      const button = page.locator('[data-ui="stats-song-menu"]').first();
      if (view === 'stats') await button.click();
      else await page.locator('[data-ui="track-row"]').first().click({ button: 'right' });
      await page.locator('[data-ui="context-menu"]').waitFor();
    }
    if (values.history && view === 'stats') {
      await page.evaluate(() =>
        window.nusic.commands.dispatch({ id: 'history.show', args: {}, origin: 'menu' }),
      );
      await page.locator('[data-ui="history-import"]').first().waitFor();
    }
    if (values.stage !== undefined) await stageShot(page, values.stage, values['stage-lyrics']);
    if (values.motion !== undefined) await motionShot(app, page, values.motion, Number(values.at));
    if (values.remote !== undefined) await remoteShot(app, page, values.remote);
    if (values['seek-hover'] !== undefined) {
      const seek = page.locator('[data-ui="now-playing-seek"]:visible').last();
      const box = await seek.boundingBox();
      if (box)
        await page.mouse.move(
          box.x + box.width * Number(values['seek-hover']),
          box.y + box.height / 2,
        );
    }
    await page.waitForTimeout(800);
    const stageName =
      (values.stage === undefined ? '' : `-stage-${values.stage}`) +
      (values.motion === undefined ? '' : `-motion-${values.motion}`);
    const name = (suffix: string): string =>
      join(
        outDir,
        `${view.replaceAll('/', '-')}${values.lyrics ? `-lyrics-${values.lyrics}` : ''}${stageName}${values['reduced-motion'] ? '-reduced' : ''}${values.doctor ? `-${values.doctor.replace('+', '-')}` : ''}${values['song-menu'] ? '-song-menu' : ''}${suffix}${values.suffix ? `-${values.suffix}` : ''}${values.theme ? `-${values.theme}` : ''}${values.scheme ? `-${values.scheme}` : ''}-${String(width)}x${String(height)}.png`,
      );
    const main = values['theme-editor'] === undefined ? '' : '-theme-editor';
    await page.screenshot({ path: name(main) });
    console.log(name(main));
    if (values.edit !== undefined) {
      const editor = page.locator('[data-ui="tag-editor"]');
      await editor.getByRole('button', { name: /Letter case/ }).click();
      await page.getByRole('option', { name: 'UPPER CASE' }).click();
      await editor.getByRole('button', { name: 'Fix case' }).click();
      await editor.getByRole('textbox', { name: 'Album', exact: true }).fill('Shot Album');
      await editor.getByRole('button', { name: /^Preview/ }).click();
      await page.locator('[data-ui="tag-preview-row"]').first().waitFor();
      await page.waitForTimeout(400);
      await page.screenshot({ path: name('-preview') });
      console.log(name('-preview'));
    }
  }
} finally {
  await app.close();
}

/** Deletes the fixture's missing file, then waits for the Doctor's reading and the analysis. */
async function doctorReady(ui: Page, dir: string): Promise<void> {
  rmSync(join(dir, GONE));
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'doctor.check', args: {}, origin: 'menu' }),
  );
  for (const deadline = Date.now() + 120_000; Date.now() < deadline;) {
    const s = await ui.evaluate(() => window.nusic.doctor.summary({}));
    const missing = s.ok ? s.value.counts.find((c) => c.id === 'missing')?.count : 0;
    if (s.ok && !s.value.probe.running && s.value.analyzing === 0 && missing === 1) return;
    await new Promise((res) => setTimeout(res, 300));
  }
  throw new Error('the Doctor did not finish within 120 s');
}

/** The Spotify card in `state`, through the real UI and the fake Web API. */
async function spotifyCard(app: ElectronApplication, page: Page, state: string): Promise<void> {
  await page.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'spotify.connect', args: {}, origin: 'palette' }),
  );
  const card = page.locator('[data-ui="spotify"]');
  if (state !== 'off') {
    await card.locator('[data-ui="spotify-client-id"] input').fill(CLIENT_ID);
    await card.getByRole('button', { name: 'Connect' }).click();
    await page.locator('[data-ui="spotify"][data-state="waiting"]').waitFor();
  }
  if (state === 'connected') {
    await answerCallback(app);
    await page.locator('[data-ui="spotify-playlist"]').first().waitFor();
    for (const name of ['Morning Run', 'Late Night Drive'])
      await card.locator('[data-ui="spotify-playlist"]').getByText(name, { exact: true }).click();
  }
  await card.evaluate((el) => {
    el.scrollIntoView({ block: 'end' });
  });
}

/** The other sources' cards, ListenBrainz connected with two playlists picked. */
async function sourceCards(page: Page): Promise<void> {
  await page.evaluate(
    (token) => window.nusic.scrobble.signIn({ service: 'listenbrainz', token }),
    LB_TOKEN,
  );
  await page.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'import.fromSource',
      args: { source: 'listenbrainz' },
      origin: 'palette',
    }),
  );
  const rows = page.locator('[data-ui="listenbrainz-playlist"]');
  await rows.first().waitFor();
  for (const l of LB_LISTS.slice(0, 2)) await rows.getByText(l.title, { exact: true }).click();
  await page.locator('[data-ui="source-youtube-music"]').evaluate((el) => {
    el.scrollIntoView({ block: 'start' });
  });
}

/** The LAN remote on loopback, paired through the real UI with the native questions answered. */
async function remoteShot(app: ElectronApplication, page: Page, mode: string): Promise<void> {
  await app.evaluate(({ dialog }) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
  });
  await page.evaluate(() =>
    window.nusic.settings.set({ id: 'remote.address', value: '127.0.0.1' }),
  );
  const dialog = page.locator('[data-ui="remote-pairing"]');
  const pair = async (name: string): Promise<string> => {
    await page.getByRole('button', { name }).click();
    const link = (await dialog.locator('[data-ui="remote-link"]').textContent()) ?? '';
    return link;
  };
  const owner = await pair('Pair a phone');
  await dialog.getByRole('button', { name: 'Done' }).click();
  const guest = await pair('Invite a guest');
  if (mode !== 'pair') await dialog.getByRole('button', { name: 'Done' }).click();
  // The guest asks for the first song its search finds.
  await app.evaluate(async (_e, link) => {
    const url = new URL(link);
    const auth = { Authorization: `Bearer ${url.hash.slice(3)}` };
    const found = (await (
      await fetch(new URL('/api/search?q=a', url), { headers: auth })
    ).json()) as {
      tracks: { id: number }[];
    };
    await fetch(new URL('/api/command', url), {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 'party.request', args: { trackId: found.tracks[0]?.id } }),
    });
  }, guest);
  await page.locator('[data-ui="remote-request"]').first().waitFor();
  if (mode !== 'phone') return;
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, link) => {
    const w = new BrowserWindow({
      width: 390,
      height: 844,
      show: false,
      webPreferences: { partition: 'shot-phone', sandbox: true, contextIsolation: true },
    });
    void w.loadURL(link);
  }, owner);
  const phone = await opened;
  await phone.locator('[data-ui="remote-now"] h1').waitFor();
  await phone.locator('[data-ui="remote-search"]').fill('a');
  await phone.locator('[data-ui="remote-results"] [data-ui="remote-track"]').first().waitFor();
  await phone.waitForTimeout(1500); // the covers
  const file = join(outDir, 'remote-phone-390x844.png');
  await phone.screenshot({ path: file });
  console.log(file);
  await phone.close();
}

/** Adds the generated song with chapters, plays it, and pauses at `at` s once its waveform shows. */
async function waveformShot(app: ElectronApplication, page: Page, at: number): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-shot-wave-'));
  waveformSong(dir);
  await addLibrary(app, page, dir);
  const send = (id: string, args: object = {}) =>
    page.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);
  const found = await page.evaluate((q) => window.nusic.library.search({ query: q }), WAVE_TITLE);
  const trackId = found.ok ? found.value.tracks[0] : undefined;
  if (trackId === undefined) throw new Error(`${WAVE_TITLE} was not indexed`);
  await send('playback.playTrack', { trackId });
  await page.locator('[data-ui="now-playing-waveform"]').waitFor({ timeout: 60_000 });
  await send('player.seek', { to: at });
  await send('playback.pause');
}

/**
 * Starts a motion with `start`, waits for its animations (a view transition's, or the queue's
 * slides), then holds every animation running then at `at` of its length.
 */
async function holdPartWay(
  page: Page,
  start: () => Promise<void>,
  at: number,
  kind: 'view-transition' | 'slide',
): Promise<void> {
  await start();
  await page.waitForFunction(
    (k) =>
      document
        .getAnimations()
        .some((a) =>
          k === 'slide'
            ? a.id === 'slide'
            : (a.effect as KeyframeEffect | null)?.pseudoElement?.startsWith('::view-transition'),
        ),
    kind,
    { polling: 5, timeout: 5000 },
  );
  await page.evaluate((f) => {
    for (const a of document.getAnimations()) {
      const timing = a.effect?.getComputedTiming();
      if (a.playState !== 'running' || !timing || timing.iterations === Infinity) continue;
      a.pause();
      a.currentTime = ((timing.delay ?? 0) + Number(timing.duration)) * f;
    }
  }, at);
}

/** --motion: one of 7.5's motions, caught part way. */
async function motionShot(
  app: ElectronApplication,
  page: Page,
  kind: string,
  at: number,
): Promise<void> {
  const dispatch = (id: string, args: unknown = {}) =>
    page.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);
  if (kind === 'album') {
    const tile = page.locator('[data-ui="album-tile"]:has(img[data-ui="art"])').first();
    await tile.waitFor();
    await holdPartWay(page, () => tile.click(), at, 'view-transition');
  } else if (kind === 'queue') {
    const ids = await page.evaluate(async () => {
      const r = await window.nusic.library.list({
        source: { kind: 'all', sort: { by: 'title', desc: false } },
      });
      // Five songs with different titles: every 300th.
      return r.ok ? r.value.ids.filter((_, i) => i % 300 === 0).slice(0, 5) : [];
    });
    await dispatch('queue.add', { trackIds: ids });
    if ((await page.locator('[data-ui="right-panel"]').count()) === 0)
      await dispatch('view.toggleQueue');
    const first = page
      .locator('[data-ui="queue-section"][data-state="manual"] [role="row"]')
      .first();
    await first.click();
    await holdPartWay(page, () => page.keyboard.press('Alt+ArrowDown'), at, 'slide');
  } else if (kind === 'notice') {
    const notice = (messageKey: string, level = 'info') =>
      app.evaluate(
        ({ BrowserWindow }, n) => {
          for (const w of BrowserWindow.getAllWindows())
            if (w.webContents.getURL().includes('/renderer/'))
              w.webContents.send('nusic:event', 'app.notice', n);
        },
        { level, messageKey },
      );
    await notice('notice.engine.crashed', 'warning');
    await notice('notice.undo.nothing');
    await notice('notice.undo.invalid');
    await page.waitForTimeout(600);
    // The newest goes: the others move down into its place.
    const close = page.locator('[data-ui="notices"] button[aria-label]').last();
    await holdPartWay(page, () => close.click(), at, 'slide');
  } else if (kind === 'glow') {
    // The generated songs last about 2 s: on repeat, so the song still plays.
    await dispatch('player.repeat', { mode: 'one' });
    await dispatch('playback.play');
    await page.evaluate(async () => {
      await window.nusic.settings.set({ id: 'appearance.beatGlow', value: true });
      window.nusicVizDebug.drive('music');
    });
    await page.locator('[data-ui="beat-glow"]').first().waitFor();
    await page.waitForTimeout(1500);
  } else if (kind === 'skeleton') {
    await page.evaluate(() => {
      window.location.hash = '#/albums';
    });
    await app.evaluate(({ ipcMain }) => {
      // Test-only: Electron keeps invoke handlers in this map (checked against Electron 45).
      const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
        ._invokeHandlers;
      const real = handlers.get('library.album') as (...a: unknown[]) => Promise<unknown>;
      handlers.set('library.album', async (...a: unknown[]) => {
        await new Promise((r) => setTimeout(r, 4000));
        return real(...a);
      });
    });
    await page.evaluate(() => {
      window.location.hash = '#/album/1';
    });
    await page.locator('[data-ui="skeleton"]').waitFor();
    await page.waitForTimeout(700);
  } else throw new Error(`--motion: unknown ${kind}`);
}

/**
 * Stage view (7.1) over the view. With `at`, the playing song first gets synced lyrics (a public
 * domain hymn, lines 0.3 s apart, each timed word by word) and pauses at `at` seconds.
 */
async function stageShot(page: Page, mode: string, at: string | undefined): Promise<void> {
  const send = (id: string, args: object = {}) =>
    page.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);
  const words = [
    'Amazing grace, how sweet the sound',
    'That saved a wretch like me',
    'I once was lost, but now am found',
    'Was blind, but now I see',
    '’Twas grace that taught my heart to fear',
    'And grace my fears relieved',
  ];
  const lines =
    at === undefined
      ? null
      : words.map((text, i) => {
          const ms = 100 + i * 300;
          const parts = text.split(/(?<= )/);
          const step = 280 / parts.length;
          return {
            ms,
            text,
            words: parts.map((w, j) => ({ ms: ms + Math.round(j * step), text: w })),
          };
        });
  if (lines) await send('playback.pause');
  const trackId = await page.evaluate(async () => {
    const r = await window.nusic.player.snapshot({});
    return r.ok ? r.value.current : null;
  });
  if (trackId === null) throw new Error('--stage needs --play');
  if (lines) await send('lyrics.save', { trackId, lyrics: { synced: true, lines } });
  // Something up next for the peek.
  await send('queue.add', { trackIds: [trackId + 1, trackId + 2] });
  await send('view.toggleStage');
  await page.locator('[data-ui="stage"]').waitFor();
  if (at !== undefined) {
    await send('player.seek', { to: Number(at) });
    await page.locator('[data-ui="stage-lyrics"][data-state="synced"]').waitFor();
  }
  await page.waitForTimeout(mode === 'idle' ? 4500 : 1500);
}

async function miniShots(app: ElectronApplication, page: Page, layouts: string[]): Promise<void> {
  const send = (id: string, args: object) =>
    page.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
      id,
      args,
    ] as const);
  await send('mini.toggle', {});
  const mini = await windowByUrl(app, '/mini/');
  for (const layout of layouts) {
    if (!(MINI_LAYOUTS as readonly string[]).includes(layout))
      throw new Error(`no layout ${layout}`);
    await send('mini.setLayout', { layout });
    await mini.setViewportSize(MINI_SIZES[layout as MiniLayout]);
    await mini.waitForSelector(`[data-ui="mini"][data-layout="${layout}"]`);
    // No pointer has entered the page yet, so the art layout shows the bare cover first.
    await mini.waitForTimeout(800);
    const file = (suffix: string): string =>
      join(outDir, `mini-${layout}${suffix}${values.theme ? `-${values.theme}` : ''}.png`);
    await mini.screenshot({ path: file('') });
    console.log(file(''));
    if (layout === 'art') {
      await mini.mouse.move(120, 120);
      await mini.waitForTimeout(400);
      await mini.screenshot({ path: file('-hover') });
      console.log(file('-hover'));
    }
  }
}
