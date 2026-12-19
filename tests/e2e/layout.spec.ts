// Milestone 6.5 (phase-6-theming.md §6.5): layout, behavior and window chrome. Every knob is a
// setting and every action a command; safe mode shows the default layout (ADR-420).
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import i18next from 'i18next';
import { APP_NAME } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 120;

// The app's own words, as src/shared/i18n builds them (Playwright can't import its JSON module).
const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: JSON.parse(
        readFileSync(join(repo, 'src/shared/i18n/en.json'), 'utf8'),
      ) as object,
    },
  },
  initAsync: false,
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});
const t = (key: string, options: Record<string, unknown> = {}): string => i18n.t(key, options);

let userData: string;
let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-layout-')), 'Music');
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
  userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-layout-'));
  app = await launch({ userData });
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await run('library.addFolder', { mode: 'watched' });
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok ? r.value.tracks : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(TRACKS);
});

test.afterAll(async () => {
  await app.close();
});

const run = (id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const set = async (id: string, value: unknown): Promise<void> => {
  const r = await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
    id,
    value,
  ] as const);
  expect(r.ok, id).toBe(true);
};
const setting = async (id: string): Promise<unknown> => {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value[id] : undefined;
};
const go = (view: string): Promise<void> =>
  ui.evaluate((v) => {
    window.location.hash = `#/${v}`;
  }, view);
const appRoot = () => ui.locator('[data-ui="app"]');
const links = () =>
  ui.locator('[data-ui="sidebar-item"]').evaluateAll((els) => els.map((e) => e.dataset.item));
const height = (selector: string) =>
  ui
    .locator(selector)
    .first()
    .evaluate((e) => Math.round(e.getBoundingClientRect().height));

test('the sidebar hides, moves and collapses its links, and pins a playlist', async () => {
  await go('songs');
  const sidebar = ui.locator('[data-ui="sidebar"]');
  // Hide from the link's context menu; the palette and Settings show it again.
  await sidebar.getByRole('link', { name: t('nav.albums') }).click({ button: 'right' });
  await ui.getByRole('menuitem', { name: t('nav.hide') }).click();
  await expect.poll(links).not.toContain('albums');
  // Alt+↓ moves the focused link past the next one shown, and it keeps focus.
  await sidebar.getByRole('link', { name: t('nav.songs') }).focus();
  await ui.keyboard.press('Alt+ArrowDown');
  await expect.poll(async () => (await links()).slice(0, 2)).toEqual(['artists', 'songs']);
  await expect(sidebar.getByRole('link', { name: t('nav.songs') })).toBeFocused();
  await go('settings/layout/sidebarItems');
  const editor = ui.locator('[data-setting="layout.sidebarItems"]');
  await editor.getByText(t('nav.albums'), { exact: true }).click();
  // Shown again where it was: Songs moved past it while it was hidden.
  const first3 = async () => (await links()).slice(0, 3);
  await expect.poll(first3).toEqual(['artists', 'albums', 'songs']);
  const up = editor.getByRole('button', { name: t('nav.moveUpNamed', { name: t('nav.songs') }) });
  await up.click();
  await expect.poll(first3).toEqual(['artists', 'songs', 'albums']);
  await up.click();
  await expect.poll(first3).toEqual(['songs', 'artists', 'albums']);
  await expect(up).toBeDisabled();

  // Pinned from the playlist's menu: under the links, also when the sidebar is collapsed.
  const mostPlayed = ui.locator('[data-ui="sidebar-playlist"]', { hasText: 'Most Played' });
  await mostPlayed.click({ button: 'right' });
  await ui.getByRole('menuitem', { name: t('cmd.playlist.pin') }).click();
  const pin = ui.locator('[data-ui="sidebar-pin"]');
  await expect(pin).toHaveAccessibleName('Most Played');
  await ui.locator('[data-ui="sidebar-collapse"]').click();
  await expect(sidebar).toHaveAttribute('data-state', 'collapsed');
  await expect(appRoot()).toHaveAttribute('data-sidebar', 'collapsed');
  await expect(ui.locator('[data-ui="sidebar-playlists"]')).toHaveCount(0);
  await expect(sidebar.getByRole('link', { name: t('nav.songs') })).toBeVisible();
  await pin.click();
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toMatch(/^#\/playlist\/\d+$/);
  expect(await height('[data-ui="sidebar"]')).toBeGreaterThan(0);
  expect(await sidebar.evaluate((e) => Math.round(e.getBoundingClientRect().width))).toBeLessThan(
    100,
  );
  await run('view.toggleSidebar');
  await expect(sidebar).toHaveAttribute('data-state', 'expanded');
  await pin.click({ button: 'right' });
  await ui.getByRole('menuitem', { name: t('cmd.playlist.unpin') }).click();
  await expect(pin).toHaveCount(0);
  await expect.poll(() => setting('layout.pinnedPlaylists')).toEqual([]);
});

test('the panel sits right, under or floating, resizes, and is remembered per view', async () => {
  await go('songs');
  const panel = ui.locator('[data-ui="right-panel"]');
  await run('view.toggleQueue');
  await expect(panel).toHaveAttribute('data-position', 'right');
  await panel.getByRole('button', { name: t('panel.position') }).click();
  await ui.getByRole('menuitem', { name: t('panel.at.bottom') }).click();
  await expect(panel).toHaveAttribute('data-position', 'bottom');
  await expect(appRoot()).toHaveAttribute('data-panel-position', 'bottom');
  // The edge toward the content resizes it from the keyboard (and by dragging).
  const edge = panel.getByRole('separator', { name: t('panel.resizeHeight') });
  await edge.focus();
  await ui.keyboard.press('ArrowUp');
  await ui.keyboard.press('ArrowUp');
  await expect(edge).toHaveAttribute('aria-valuenow', '312');
  await expect.poll(() => height('[data-ui="right-panel"]')).toBe(312);
  const box = await edge.boundingBox();
  if (!box) throw new Error('no resizer');
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await ui.mouse.down();
  await ui.mouse.move(box.x + box.width / 2, box.y + box.height / 2 - 40, { steps: 4 });
  await ui.mouse.up();
  await expect(edge).toHaveAttribute('aria-valuenow', '352');

  // Albums has no place of its own yet: the panel stays as it was; then it floats there.
  await go('albums');
  await expect(panel).toHaveAttribute('data-position', 'bottom');
  await run('view.setPanelPosition', { position: 'floating' });
  await expect(panel).toHaveAttribute('data-position', 'floating');
  await run('view.toggleQueue');
  await expect(panel).toHaveCount(0);
  await go('songs');
  await expect(panel).toHaveAttribute('data-position', 'bottom');
  await expect.poll(() => height('[data-ui="right-panel"]')).toBe(352);
  await go('albums');
  await expect(panel).toHaveCount(0);
  await expect
    .poll(() => setting('layout.panels'))
    .toMatchObject({
      songs: { panel: 'queue', position: 'bottom', height: 352 },
      albums: { panel: null, position: 'floating' },
    });
  // Opening the lyrics there puts them where the view's panel goes.
  await run('view.toggleLyrics');
  await expect(panel).toHaveAttribute('data-state', 'lyrics');
  await expect(panel).toHaveAttribute('data-position', 'floating');
  await run('view.toggleLyrics');
  await set('layout.panels', {});
});

test('the now-playing bar takes each preset, at the bottom or the top', async () => {
  await go('songs');
  const bar = '[data-ui="now-playing"]';
  const shuffle = ui.locator(bar).getByRole('button', { name: t('player.shuffle') });
  for (const [preset, h] of [
    ['minimal', 60],
    ['centered', 108],
    ['artForward', 120],
    ['classic', 84],
  ] as const) {
    await run('view.setBarPreset', { preset });
    await expect(appRoot()).toHaveAttribute('data-bar-preset', preset);
    await expect.poll(() => height(bar), preset).toBe(h);
    if (preset === 'minimal') await expect(shuffle).toBeHidden();
    else await expect(shuffle).toBeVisible();
  }
  await run('view.setBarPosition', { position: 'top' });
  await expect(appRoot()).toHaveAttribute('data-bar-position', 'top');
  const top = (s: string) => ui.locator(s).evaluate((e) => e.getBoundingClientRect().top);
  await expect.poll(async () => (await top(bar)) < (await top('[data-ui="content"]'))).toBe(true);
  await run('view.setBarPosition', { position: 'bottom' });
  await expect.poll(async () => (await top(bar)) > (await top('[data-ui="content"]'))).toBe(true);
});

test('song lists take a density, stripes, art in rows and album headings', async () => {
  await go('songs');
  const row = '[data-ui="track-row"]';
  await expect(ui.locator(row).first()).toBeVisible();
  for (const [density, h] of [
    ['compact', 29],
    ['spacious', 45],
    ['comfortable', 36],
  ] as const) {
    await run('view.setDensity', { density });
    // The lists mount afresh and measure their rows again.
    await expect.poll(() => height(row), density).toBe(h);
    const tops = await ui
      .locator(row)
      .evaluateAll((els) => els.slice(0, 3).map((e) => e.getBoundingClientRect().top));
    expect(Math.round((tops[1] ?? 0) - (tops[0] ?? 0)), density).toBe(h);
  }
  const table = ui.locator('[data-ui="track-table"]');
  await set('layout.zebra', true);
  await expect(table).toHaveAttribute('data-zebra', 'true');
  await set('layout.rowArt', true);
  await expect(ui.locator(`${row} [data-ui="art"]`).first()).toBeVisible();
  // Album headings under an album sort (Songs sorts by artist by default), none by title.
  await set('layout.groupByAlbum', true);
  const group = ui.locator('[data-ui="track-group"]');
  await expect(group.first()).toBeVisible();
  await expect(group.first()).toHaveAttribute('aria-hidden', 'true');
  await expect(table).toHaveAttribute('aria-rowcount', String(TRACKS + 1));
  await table.getByRole('columnheader', { name: t('column.title'), exact: true }).click();
  await expect(group).toHaveCount(0);
  await table.getByRole('columnheader', { name: t('column.artist'), exact: true }).click();
  await expect(group.first()).toBeVisible();
  for (const id of ['layout.zebra', 'layout.rowArt', 'layout.groupByAlbum']) await set(id, false);
  await expect(group).toHaveCount(0);
});

test('album grids take captions, art shapes and a play button on hover', async () => {
  await go('albums');
  const tile = ui.locator('[data-ui="album-tile"]').first();
  await expect(tile).toBeVisible();
  const title = (await tile.getAttribute('aria-label'))?.split(',')[0] ?? '';
  await set('layout.gridCaptions', 'none');
  await expect(tile).not.toContainText(title);
  await expect(tile).toHaveAccessibleName(
    new RegExp(`^${title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`),
  );
  await set('layout.gridCaptions', 'title');
  await expect(tile).toContainText(title);
  await set('layout.artShape', 'circle');
  await expect
    .poll(() => tile.locator('[data-ui="art"]').evaluate((e) => getComputedStyle(e).borderRadius))
    .toBe('50%');
  await tile.hover();
  const play = tile.locator('[data-ui="tile-play"]');
  await expect(play).toHaveCSS('opacity', '1');
  await play.click();
  await expect
    .poll(() => ui.locator('[data-ui="now-playing"]').getAttribute('data-state'))
    .not.toBe('idle');
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toBe('#/albums');
  await run('playback.toggle');
  await set('layout.gridCaptions', 'both');
  await set('layout.artShape', 'rounded');
});

test('fonts: a typed family is quoted, a hostile one refused; size, numerals, icons, motion', async () => {
  await go('settings/appearance/fontUi');
  // A field with suggestions (a datalist) is a combobox.
  const field = ui.getByRole('combobox', { name: t('set.fontUi.label') });
  const token = (name: string) =>
    ui.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
  await field.fill('Nusic Test Sans');
  await field.press('Enter');
  await expect.poll(() => token('--font-ui')).toMatch(/^"Nusic Test Sans", /);
  // Data, never CSS: the field refuses it and so does main.
  await field.fill('x"; } body { display: none');
  await field.press('Enter');
  await expect(field).toHaveAttribute('aria-invalid', 'true');
  await expect.poll(() => setting('appearance.fontUi')).toBe('Nusic Test Sans');
  const r = await ui.evaluate(() =>
    window.nusic.settings.set({ id: 'appearance.fontUi', value: 'a;b{}' }),
  );
  expect(r.ok).toBe(false);
  // Installed families come from queryLocalFonts() through the local-fonts check (ADR-011).
  const installed = await ui.evaluate(async () => {
    const w = window as { queryLocalFonts?: () => Promise<unknown[]> };
    return (await w.queryLocalFonts?.())?.length ?? 0;
  });
  await expect(ui.locator('[data-ui="font-list"]').first()).toHaveAttribute(
    'data-state',
    installed > 0 ? 'ready' : 'empty',
  );
  await set('appearance.fontUi', '');

  await set('appearance.fontSize', 18);
  await expect.poll(() => ui.evaluate(() => getComputedStyle(document.body).fontSize)).toBe('18px');
  await set('appearance.fontSize', 14);
  await set('appearance.tabularNumerals', false);
  await expect.poll(() => token('--numerals')).toBe('normal');
  await set('appearance.tabularNumerals', true);

  const icon = () => ui.locator('[data-ui="sidebar-item"] svg path').first().getAttribute('d');
  const regular = await icon();
  await set('appearance.iconWeight', 'bold');
  await expect.poll(icon).not.toBe(regular);
  await set('appearance.iconWeight', 'regular');
  await expect.poll(icon).toBe(regular);

  const motion = () => ui.evaluate(() => document.documentElement.dataset.motion);
  await ui.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(motion).toBe('reduced');
  await ui.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(motion).toBe('full');
  await set('appearance.motion', 'none');
  await expect.poll(motion).toBe('none');
  await set('appearance.motion', 'auto');
});

test('the interface scale zooms the window', async () => {
  const dpr = () => ui.evaluate(() => window.devicePixelRatio);
  const base = await dpr();
  await set('window.uiScale', 125);
  await expect.poll(dpr).toBeCloseTo(base * 1.25, 5);
  await set('window.uiScale', 100);
  await expect.poll(dpr).toBeCloseTo(base, 5);
});

test('a title bar change says it waits for a restart; the blurred backdrop shows at once', async () => {
  await go('settings/window/titlebar');
  const row = ui.locator('[data-setting="window.titlebar"]');
  await row.getByText(t('settings.value.native'), { exact: true }).click();
  const notice = row.locator('[data-ui="restart-notice"]');
  await expect(notice).toContainText(t('settings.restartNeeded'));
  // Restart now relaunches (stubbed here) with this run's arguments.
  await app.evaluate(({ app: a }) => {
    const g = globalThis as { restart?: unknown; quit?: () => void };
    g.quit = a.quit.bind(a);
    a.relaunch = (o) => {
      g.restart = o?.args ?? [];
    };
    a.quit = () => undefined;
  });
  await notice.getByRole('button', { name: t('settings.restartNow') }).click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as { restart?: string[] }).restart))
    .toBeDefined();
  await app.evaluate(({ app: a }) => {
    const g = globalThis as { quit?: () => void };
    if (g.quit) a.quit = g.quit;
  });
  await row.getByText(t('settings.value.custom'), { exact: true }).click();
  await expect(notice).toHaveCount(0);

  const backdrop = ui.locator('[data-setting="window.backdrop"]');
  await backdrop.getByText(t('settings.value.artBlur'), { exact: true }).click();
  await expect
    .poll(() => ui.evaluate(() => document.documentElement.dataset.backdrop))
    .toBe('artBlur');
  await expect(ui.locator('[data-ui="backdrop"]')).toHaveCount(1);
  await expect(backdrop.locator('[data-ui="restart-notice"]')).toHaveCount(0);
  await backdrop.getByText(t('settings.value.solid'), { exact: true }).click();
  await expect(ui.locator('[data-ui="backdrop"]')).toHaveCount(0);
});

test('Settings › Performance gathers what makes the app lighter, each the same setting as in its own section', async () => {
  await go('settings');
  const perf = ui.locator('[data-ui="settings-performance"]');
  await expect(
    perf.getByRole('heading', { name: t('settings.category.performance') }),
  ).toBeVisible();
  const shown = () =>
    perf
      .locator('[data-performance]')
      .evaluateAll((els) => els.map((e) => (e as HTMLElement).dataset.performance));
  expect(await shown()).toEqual([
    'window.backdrop',
    'analysis.background',
    'analysis.workers',
    'analysis.pauseOnBattery',
    'playback.bufferCapMb',
    'playback.keepEngineAwake',
    'layout.waveform',
    'stage.drift',
    'visualizer.stage',
    'visualizer.bar',
    'visualizer.maxFps',
    'appearance.beatGlow',
    'library.watch',
    'appearance.skin',
    'appearance.motion',
  ]);
  // Described by what turning it off saves; in its own section, by what it does.
  const here = perf.locator('[data-performance="stage.drift"]');
  const home = ui.locator('[data-setting="stage.drift"]');
  await expect(here).toContainText(t('set.stageDrift.perf'));
  await expect(home).toContainText(t('set.stageDrift.desc'));
  await here.locator('label').click();
  await expect.poll(() => setting('stage.drift')).toBe(false);
  await expect(home.locator('input[role="switch"]')).not.toBeChecked();
  await expect(home.locator('[data-ui="setting-changed"]')).toBeVisible();
  await home.getByRole('button', { name: /^Reset / }).click();
  await expect.poll(() => setting('stage.drift')).toBe(true);
  await expect(here.locator('input[role="switch"]')).toBeChecked();

  // A search for the section's name shows all of it; the palette's Go to Performance scrolls to it.
  const search = ui.locator('[data-ui="settings-search"]').getByRole('searchbox');
  await search.fill(t('settings.category.performance'));
  expect(await shown()).toHaveLength(15);
  await search.fill('');
  await go('albums');
  await go('settings/performance');
  await expect(perf.getByRole('heading')).toBeInViewport();
});

test('safe mode shows the default layout and keeps the saved one', async () => {
  await run('view.setBarPreset', { preset: 'minimal' });
  await run('view.setDensity', { density: 'compact' });
  await set('layout.sidebarCollapsed', true);
  await set('window.titlebar', 'none');
  await expect(appRoot()).toHaveAttribute('data-sidebar', 'collapsed');
  await app.close();

  app = await launch({ userData, args: ['--safe-mode'] });
  ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="safe-mode"]')).toBeVisible();
  await expect(appRoot()).toHaveAttribute('data-bar-preset', 'classic');
  await expect(appRoot()).toHaveAttribute('data-sidebar', 'expanded');
  await expect(appRoot()).toHaveAttribute('data-titlebar', 'custom');
  await expect(ui.locator('[data-ui="titlebar"]')).toBeVisible();
  await expect.poll(() => setting('layout.density')).toBe('comfortable');
  await app.close();

  app = await launch({ userData });
  ui = await uiWindow(app);
  await expect(appRoot()).toHaveAttribute('data-bar-preset', 'minimal');
  await expect(appRoot()).toHaveAttribute('data-sidebar', 'collapsed');
  await expect(appRoot()).toHaveAttribute('data-titlebar', 'none');
  await expect.poll(() => setting('layout.density')).toBe('compact');
});
