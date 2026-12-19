// Milestone 6.1 (phase-6-theming.md): built-in themes switch live from the app menu without a
// reload, are a remembered setting, Follow System follows the
// system's light or dark preference or the clock, and each theme has a visual snapshot of the
// main views. Snapshots are compared on Linux only, against baselines recorded on Linux CI
// (ADR-387); until those exist the snapshot test skips.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { planLibrary } from '../../scripts/lib/library-plan';
import { APP_NAME } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 60;
/** The views each theme is snapshotted on: lists, a page, Settings and Stage. */
const VIEWS = ['songs', 'albums', 'album', 'settings', 'stage'];
/** The built-in themes (theme.test.ts asserts the same list against BUILTIN_THEMES). */
const THEMES = ['nightshift', 'paper', 'terminal', 'vapor', 'oxide', 'follow-system'];
const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-themes-'));

let app: ElectronApplication;
let ui: Page;

const token = (name: string) =>
  ui.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const shown = () =>
  ui.evaluate(() => ({
    theme: document.documentElement.dataset.theme,
    scheme: document.documentElement.dataset.scheme,
  }));
const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const setTheme = (id: string) =>
  ui.evaluate(
    (theme) =>
      window.nusic.commands.dispatch({ id: 'view.setTheme', args: { id: theme }, origin: 'menu' }),
    id,
  );

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-themes-lib-')), 'Music');
  const gen = spawnSync(
    process.execPath,
    [
      join(repo, 'node_modules/tsx/dist/cli.mjs'),
      'scripts/gen-library.ts',
      '--tracks',
      String(TRACKS),
      '--out',
      music,
    ],
    { cwd: repo, encoding: 'utf8' },
  );
  expect(gen.status, gen.stderr).toBe(0);
  app = await launch({ userData });
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok && r.value.roots.every((x) => x.lastScan !== null && x.scan === null)
          ? r.value.tracks
          : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(TRACKS);
});

test.afterAll(async () => {
  await app.close();
});

test('a theme picked from the app menu restyles the UI without a reload', async () => {
  await expect.poll(shown).toEqual({ theme: 'nightshift', scheme: 'dark' });
  await ui.evaluate(() => {
    Object.assign(window, { notReloaded: true });
  });
  const before = await ui.evaluate(() => getComputedStyle(document.body).backgroundColor);

  await ui.getByRole('button', { name: `${APP_NAME} menu` }).click();
  await ui.getByRole('menuitem', { name: 'Theme ›', exact: true }).click();
  const paper = ui.getByRole('menuitemradio', { name: 'Paper' });
  await expect(ui.getByRole('menuitemradio', { name: 'Nightshift' })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  await paper.click();

  await expect.poll(shown).toEqual({ theme: 'paper', scheme: 'light' });
  await expect.poll(() => token('--surface-0')).toBe('oklch(0.94 0.012 85)');
  expect(await ui.evaluate(() => getComputedStyle(document.body).backgroundColor)).not.toBe(before);
  expect(await ui.evaluate(() => 'notReloaded' in window)).toBe(true);
  const saved = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(saved.ok && saved.value['appearance.theme']).toBe('paper');

  // The menu shows the new choice.
  await ui.getByRole('button', { name: `${APP_NAME} menu` }).click();
  await ui.getByRole('menuitem', { name: 'Theme ›', exact: true }).click();
  await expect(paper).toHaveAttribute('aria-checked', 'true');
  await ui.keyboard.press('Escape');
  await ui.keyboard.press('Escape');
});

test('Follow System follows the system, or the clock when time of day is on', async () => {
  await setTheme('follow-system');
  await ui.emulateMedia({ colorScheme: 'light' });
  await expect.poll(shown).toEqual({ theme: 'follow-system', scheme: 'light' });
  await expect.poll(() => token('--surface-0')).toBe('oklch(0.94 0.012 85)');
  await ui.emulateMedia({ colorScheme: 'dark' });
  await expect.poll(shown).toEqual({ theme: 'follow-system', scheme: 'dark' });
  await expect.poll(() => token('--surface-0')).toBe('oklch(0.17 0.01 60)');

  // Light from an hour ago to an hour from now: the clock wins over the dark system.
  const hours = await ui.evaluate(() => {
    const at = (offset: number): string => {
      const d = new Date(Date.now() + offset * 3_600_000);
      return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
    };
    return { on: true, light: at(-1), dark: at(1) };
  });
  await ui.evaluate(
    (v) => window.nusic.settings.set({ id: 'appearance.timeOfDay', value: v }),
    hours,
  );
  await expect.poll(shown).toEqual({ theme: 'follow-system', scheme: 'light' });
  await ui.evaluate(() =>
    window.nusic.settings.set({
      id: 'appearance.timeOfDay',
      value: { on: false, light: '07:00', dark: '19:00' },
    }),
  );
  await expect.poll(shown).toEqual({ theme: 'follow-system', scheme: 'dark' });
});

test('the saved theme survives a restart', async () => {
  await setTheme('vapor');
  await expect.poll(shown).toEqual({ theme: 'vapor', scheme: 'dark' });
  await app.close();
  app = await launch({ userData });
  ui = await uiWindow(app);
  await expect.poll(shown).toEqual({ theme: 'vapor', scheme: 'dark' });
  expect(await token('--surface-0')).toBe('oklch(0.16 0.045 295)');
});

test('every built-in theme matches its snapshot on the main views (Linux)', async () => {
  test.skip(process.platform !== 'linux', 'Linux CI is the reference renderer');
  const record = ['all', 'changed', 'missing'].includes(test.info().config.updateSnapshots);
  const shots = THEMES.flatMap((theme) =>
    VIEWS.map((view) => ({ theme, view, name: `${view}-${theme}.png` })),
  );
  const missing = shots.filter(
    (s) => !existsSync(test.info().snapshotPath(s.name, { kind: 'screenshot' })),
  );
  test.skip(
    missing.length === shots.length && !record,
    'no baselines yet; record them on Linux CI (ADR-387)',
  );
  // Once any are committed, a missing one is a failure, not a quiet skip.
  if (!record) expect(missing.map((s) => s.name)).toEqual([]);
  await ui.setViewportSize({ width: 1280, height: 800 });
  await ui.emulateMedia({ colorScheme: 'light' });
  await ui.mouse.move(1, 1);
  // Stage still: no motion (no drift), no visualizer, its controls never hiding; a song loaded.
  for (const [id, value] of [
    ['appearance.motion', 'none'],
    ['visualizer.stage', 'none'],
    ['stage.idleSeconds', 0],
  ] as const)
    await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
      id,
      value,
    ] as const);
  await expect(ui.locator(':root')).toHaveAttribute('data-motion', 'none');
  // Every cover in first (they come in after the scan), so no shot races one.
  const plan = planLibrary(TRACKS);
  const albums = () => ui.evaluate(() => window.nusic.library.albums({}));
  await expect
    .poll(async () => {
      const r = await albums();
      return r.ok ? r.value.albums.filter((a) => a.art !== null).length : 0;
    })
    .toBe(plan.filter((a) => a.withCover).length);
  const listed = await albums();
  const album = listed.ok ? listed.value.albums.find((a) => a.art !== null)?.id : undefined;
  if (album === undefined) throw new Error('no album');
  // A song with its own cover, so Stage shows art in front and behind: gen-library embeds one in
  // the first song of each album with art, but every third album's (a folder image).
  const title = plan.find((a, i) => a.withCover && (i + 1) % 3 !== 0)?.tracks[0]?.tags.title;
  const songs = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  const summaries = await ui.evaluate(
    (ids) => window.nusic.library.trackSummaries({ ids }),
    songs.ok ? songs.value.ids : [],
  );
  const song = summaries.ok ? summaries.value.tracks.find((x) => x.title === title) : undefined;
  if (song?.art == null) throw new Error(`no ${String(title)} with its cover`);
  await dispatch('playback.playTrack', { trackId: song.id });
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
  await dispatch('player.seek', { to: 0 });
  for (const { theme, view, name } of shots) {
    await setTheme(theme);
    await expect.poll(shown).toMatchObject({ theme });
    if (view === 'stage') {
      await dispatch('view.toggleStage');
      await expect(ui.locator('[data-ui="stage"]')).toBeVisible();
    } else {
      const path = view === 'album' ? `album/${String(album)}` : view;
      await ui.evaluate((v) => {
        window.location.hash = `#/${v}`;
      }, path);
      await ui.locator(`[data-ui="${view}-view"]`).waitFor();
    }
    // Leaving Stage's full screen can hand the window the desktop's real pointer: park it again.
    await ui.mouse.move(1, 1);
    await expect(ui).toHaveScreenshot(name, { maxDiffPixelRatio: 0.002 });
    if (view === 'stage') await dispatch('view.closeStage');
  }
});
