// Milestone 6.3 (phase-6-theming.md): the accent follows the playing album's art (from the
// palette the tasks window extracts), a track with no art keeps the theme's, the change animates
// unless motion is reduced, and a synced desktop palette file restyles the app within a second of
// changing, keeping its last colors through a bad write.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_NAME } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 60;

let app: ElectronApplication;
let ui: Page;

const token = (name: string) =>
  ui.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);
const dispatch = (id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const play = (trackId: number) => dispatch('playback.playTrack', { trackId });

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-dyn-lib-')), 'Music');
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
  app = await launch({ userData: mkdtempSync(join(tmpdir(), 'nusic-e2e-dyn-')) });
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await dispatch('library.addFolder', { mode: 'watched' });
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

test('the accent follows the album art, and a track without art keeps the theme’s', async () => {
  // Reduced motion: the token lands at once instead of 600 ms later.
  await ui.emulateMedia({ reducedMotion: 'reduce' });
  // From the app menu, for the theme showing.
  await ui.getByRole('button', { name: `${APP_NAME} menu` }).click();
  await ui.getByRole('menuitem', { name: 'Album-art color ›', exact: true }).click();
  await ui.getByRole('menuitemradio', { name: 'Accent', exact: true }).click();
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['appearance.artColor'] : null;
    })
    .toEqual({ nightshift: 'accent' });
  // The art layer is on once its tokens are registered to transition.
  await expect
    .poll(() => ui.evaluate(() => getComputedStyle(document.documentElement).transitionProperty))
    .toContain('--accent');
  const themeAccent = await token('--accent');

  // Two covers whose most vibrant colors are far apart, and an album with no art.
  const albums = await ui.evaluate(async () => {
    const r = await window.nusic.library.albums({});
    if (!r.ok) return [];
    const out: { art: string | null; track: number; hue: number | null }[] = [];
    for (const a of r.value.albums) {
      const d = await window.nusic.library.album({ id: a.id });
      const track = d.ok ? d.value.album?.trackIds[0] : undefined;
      if (track === undefined) continue;
      let hue: number | null = null;
      if (a.art) {
        const p = await window.nusic.covers.palette({ hash: a.art });
        const vivid = (p.ok ? (p.value.swatches ?? []) : [])
          .filter((s) => s.weight >= 0.04)
          .sort((x, y) => y.c - x.c)[0];
        hue = vivid?.h ?? null;
      }
      out.push({ art: a.art, track, hue });
    }
    return out;
  });
  const covered = albums.filter((a) => a.hue !== null);
  const first = covered[0];
  const apart = (x: number, y: number) => Math.min(Math.abs(x - y), 360 - Math.abs(x - y));
  const second = covered.find((a) => apart(a.hue ?? 0, first?.hue ?? 0) > 90);
  const bare = albums.find((a) => a.art === null);
  expect(first && second && bare, JSON.stringify(albums)).toBeTruthy();
  if (!first || !second || !bare) return;

  await play(first.track);
  await expect.poll(() => token('--accent'), { timeout: 10_000 }).not.toBe(themeAccent);
  const firstAccent = await token('--accent');
  await play(second.track);
  await expect
    .poll(async () => [themeAccent, firstAccent].includes(await token('--accent')))
    .toBe(false);
  await play(bare.track);
  await expect.poll(() => token('--accent')).toBe(themeAccent);
});

test('the art colors animate, except with reduced motion', async () => {
  const duration = () =>
    ui.evaluate(() => getComputedStyle(document.documentElement).transitionDuration);
  expect(await duration()).not.toContain('0.6s');
  await ui.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(duration).toContain('0.6s');
  await dispatch('view.setArtColor', { strength: 'off' });
  await expect.poll(duration).not.toContain('0.6s');
});

test('a synced desktop palette restyles the app, and a change applies in under a second', async () => {
  await dispatch('playback.pause');
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-dyn-pal-'));
  const file = join(dir, 'colors.json');
  const pywal = (background: string, foreground: string, accent: string) =>
    JSON.stringify({
      special: { background, foreground, cursor: foreground },
      colors: { color0: background, color4: accent, color7: foreground },
    });
  writeFileSync(file, pywal('#1d2021', '#ebdbb2', '#d79921'));
  const themeSurface = await token('--surface-0');
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);
  await dispatch('theme.chooseDesktopPalette');
  await expect.poll(() => token('--surface-0')).not.toBe(themeSurface);
  const synced = await token('--surface-0');

  // The [local] exit criterion: a palette-file change applies in under a second.
  const t0 = Date.now();
  writeFileSync(file, pywal('#2e3440', '#d8dee9', '#88c0d0'));
  await expect.poll(() => token('--surface-0'), { intervals: [10] }).not.toBe(synced);
  const ms = Date.now() - t0;
  console.log(`desktop palette change applied in ${String(ms)} ms`);
  expect(ms).toBeLessThan(1000);

  // A light palette brings the light scheme.
  writeFileSync(file, pywal('#fbf1c7', '#3c3836', '#076678'));
  await expect.poll(() => ui.evaluate(() => document.documentElement.dataset.scheme)).toBe('light');
  const light = await token('--surface-0');

  // The dialog shows the file's name (never its path) and maps the roles.
  await dispatch('theme.desktopPalette');
  const line = ui.locator('[data-ui="desktop-palette-file"]');
  await expect(line).toHaveAttribute('data-state', 'synced');
  await expect(line).toContainText('colors.json');
  expect(await ui.content()).not.toContain(dir);
  await expect(ui.locator('[data-ui="desktop-palette-role"]')).toHaveCount(3);
  await ui
    .locator('[data-ui="desktop-palette-role"][data-role="background"]')
    .getByRole('button')
    .click();
  await ui.getByRole('option', { name: 'The theme’s own' }).click();
  await expect.poll(() => token('--surface-0')).not.toBe(light);
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
      return r.ok ? r.value['appearance.desktopPaletteMap'] : null;
    })
    .toMatchObject({ background: null, accent: 'colors.color4' });

  // A half-written file keeps the last colors and says why.
  const kept = await token('--surface-0');
  writeFileSync(file, '{ "special": ');
  await expect(line).toHaveAttribute('data-state', 'problem');
  await expect(ui.getByRole('alert')).toContainText('isn’t JSON or TOML');
  expect(await token('--surface-0')).toBe(kept);

  await ui.getByRole('button', { name: 'Stop syncing' }).click();
  await expect(line).toHaveAttribute('data-state', 'off');
  await expect.poll(() => token('--surface-0')).toBe(themeSurface);
  await ui.getByRole('button', { name: 'Done' }).click();
});
