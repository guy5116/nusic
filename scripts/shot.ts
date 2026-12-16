// npm run shot -- <view>... [--theme <id>] [--scheme light|dark] [--size 1440x900]
//   [--library <dir> | --no-library]
//   [--play <trackId>] [--search <query>] [--playlists <n>] [--find <query>] [--palette <query>]
// Launches the app with the generated library (testing.md §7), opens each view and writes PNGs to
// .artifacts/shots/. The library defaults to tests/fixtures/generated/library-2000 when present.
import { existsSync, mkdirSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import type { ElectronApplication, Page } from '@playwright/test';
import { launch, uiWindow } from '../tests/e2e/launch';
import { installFakeYtdlp } from '../tests/fixtures/fake-tools/install';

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
  },
});
const views = positionals.length > 0 ? positionals : ['shell'];
const [width, height] = values.size.split('x').map(Number);
if (!width || !height) throw new Error('--size must look like 1440x900');

const outDir = join(import.meta.dirname, '../.artifacts/shots');
mkdirSync(outDir, { recursive: true });
const defaultLibrary = join(import.meta.dirname, '../tests/fixtures/generated/library-2000');
const library = values['no-library']
  ? undefined
  : (values.library ?? (existsSync(defaultLibrary) ? defaultLibrary : undefined));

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

// --find installs the fake yt-dlp, which would replace a real profile's managed one.
if (values.find !== undefined && values['user-data'])
  throw new Error('--find makes its own profile; leave out --user-data');
const userData =
  values['user-data'] ??
  (values.find === undefined ? undefined : mkdtempSync(join(tmpdir(), 'nusic-shot-')));
if (values.find !== undefined && userData) await installFakeYtdlp(userData);
const app = await launch({
  ...(userData ? { userData } : {}),
  env: { NUSIC_SHOT: '1' },
});
try {
  const page = await uiWindow(app);
  await page.setViewportSize({ width, height });
  if (values.scheme === 'light' || values.scheme === 'dark')
    await page.emulateMedia({ colorScheme: values.scheme });
  if (values.theme) {
    await page.evaluate(
      (id) => window.nusic.commands.dispatch({ id: 'view.setTheme', args: { id }, origin: 'menu' }),
      values.theme,
    );
    await page.waitForFunction((id) => document.documentElement.dataset.theme === id, values.theme);
  }
  if (library) await addLibrary(app, page, library);
  if (values.play) {
    await page.evaluate(
      (trackId) =>
        window.nusic.commands.dispatch({
          id: 'playback.playTrack',
          args: { trackId },
          origin: 'menu',
        }),
      Number(values.play),
    );
  }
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
  for (const view of views) {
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
    await page.waitForTimeout(800);
    const file = join(
      outDir,
      `${view.replaceAll('/', '-')}${values.theme ? `-${values.theme}` : ''}${values.scheme ? `-${values.scheme}` : ''}-${String(width)}x${String(height)}.png`,
    );
    await page.screenshot({ path: file });
    console.log(file);
  }
} finally {
  await app.close();
}
