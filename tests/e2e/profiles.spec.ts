// Milestone 6.6 (phase-6-theming.md): profiles bundle the profile-scope settings and switch from
// the Settings page and the palette; they export and import as `.nusicprofile` files, and an
// import never changes app-scope settings. Safe mode shows defaults from any profile without
// changing what is saved. The Settings page searches, and marks and resets changed settings.
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-profiles-'));
const files = mkdtempSync(join(tmpdir(), 'nusic-e2e-profile-files-'));

let app: ElectronApplication;
let ui: Page;

test.describe.configure({ mode: 'serial' });

const run = (id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const set = (id: string, value: unknown) =>
  ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [id, value] as const);
const setting = async (id: string): Promise<unknown> => {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value[id] : undefined;
};
const shown = () => ui.evaluate(() => document.documentElement.dataset.theme);
const go = (path: string) =>
  ui.evaluate((p) => {
    window.location.hash = `#/${p}`;
  }, path);
/** What settings.json holds: every app-scope setting saved, hidden ones included. */
const appFile = (): Record<string, unknown> =>
  (JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as { values: object })
    .values as Record<string, unknown>;
const profileFiles = (): Record<string, string> => {
  const dir = join(userData, 'profiles');
  return Object.fromEntries(readdirSync(dir).map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
};
const bar = () => ui.locator('[data-ui="profiles"]');

test.beforeAll(async () => {
  app = await launch({ userData });
  ui = await uiWindow(app);
});

test.afterAll(async () => {
  await app.close();
});

test('a profile is saved as new and switched from the Settings page and the palette', async () => {
  await set('appearance.theme', 'vapor');
  await set('playback.crossfadeSeconds', 4);
  await set('downloads.concurrency', 2); // app scope: the same in every profile
  await expect.poll(shown).toBe('vapor');
  await go('settings');
  await expect(bar()).toHaveAttribute('data-state', 'default');
  await bar().getByRole('button', { name: 'Save as new…' }).click();
  const dialog = ui.getByRole('dialog', { name: 'New profile' });
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Default');
  await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Night');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(bar()).toHaveAttribute('data-state', 'named');
  await set('appearance.theme', 'paper');
  await expect.poll(shown).toBe('paper');

  // The picker switches: Default's theme, and the app-scope setting unchanged.
  await bar().getByRole('button', { name: 'Profile' }).click();
  await ui.getByRole('option', { name: 'Default' }).click();
  await expect.poll(shown).toBe('vapor');
  await expect(bar()).toHaveAttribute('data-state', 'default');
  expect(await setting('playback.crossfadeSeconds')).toBe(4);
  expect(await setting('downloads.concurrency')).toBe(2);

  // So does the palette.
  await ui.locator('[data-ui="settings-view"] h1').click();
  await ui.keyboard.press('Control+k');
  await ui.keyboard.type('switch profile night');
  await expect(ui.locator('[data-ui="palette-option"][data-state="active"]')).toContainText(
    'Switch profile: Night',
  );
  await ui.keyboard.press('Enter');
  await expect.poll(shown).toBe('paper');
  await expect(bar()).toHaveAttribute('data-state', 'named');
  expect(await setting('downloads.concurrency')).toBe(2);
});

test('the Settings page searches, and marks and resets a changed setting', async () => {
  await go('settings');
  const search = ui.locator('[data-ui="settings-search"]');
  await search.getByRole('searchbox').fill('crossfade');
  await expect(search).toHaveAttribute('data-state', 'searching');
  const rows = ui.locator('[data-ui="setting"]');
  // Settings that name it, in their label or description; no others.
  await expect(ui.locator('[data-setting="window.titlebar"]')).toHaveCount(0);
  for (const r of await rows.all()) await expect(r).toContainText(/crossfade/i);
  const row = ui.locator('[data-setting="playback.crossfadeSeconds"]');
  await expect(row.locator('[data-ui="setting-changed"]')).toContainText('Changed from default');
  await row.getByRole('button', { name: /^Reset .* to its default$/ }).click();
  await expect(row.locator('[data-ui="setting-changed"]')).toHaveCount(0);
  await expect.poll(() => setting('playback.crossfadeSeconds')).toBe(0);

  await search.getByRole('searchbox').fill('zzzz nothing');
  await expect(rows).toHaveCount(0);
  await expect(ui.locator('[data-ui="settings-empty"]')).toContainText('zzzz nothing');
  // A jump from the palette shows its setting whatever the search said.
  await go('settings/playback/gapless');
  await expect(ui.locator('[data-setting="playback.gapless"]')).toHaveAttribute(
    'data-state',
    'target',
  );
  await expect(search).toHaveAttribute('data-state', 'idle');
});

test('a profile exports, and an import changes profile settings only', async () => {
  const out = join(files, 'night.nusicprofile');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path });
  }, out);
  expect((await run('profile.export')).ok).toBe(true);
  await expect.poll(() => existsSync(out)).toBe(true);
  // ProfileFileSchema's shape (Playwright can't load the shared module's JSON imports); only
  // profile settings, never this machine's (app scope).
  const exported = JSON.parse(readFileSync(out, 'utf8')) as {
    settings: Record<string, unknown>;
  };
  expect(exported).toMatchObject({ kind: 'nusic-profile', format: 1, name: 'Night' });
  expect(exported.settings['appearance.theme']).toBe('paper');
  expect(exported.settings).not.toHaveProperty('downloads.concurrency');
  expect(exported.settings).not.toHaveProperty('profiles.active');

  // A hostile file: every scope, hidden settings and the profile machinery itself.
  const hostile = join(files, 'hostile.nusicprofile');
  writeFileSync(
    hostile,
    JSON.stringify({
      kind: 'nusic-profile',
      format: 1,
      name: 'Shared',
      settings: {
        ...exported.settings,
        'appearance.theme': 'terminal',
        'network.allowLocalSources': true,
        'network.offline': true,
        'tools.paths': { ytdlp: '/tmp/evil' },
        'integrations.discord': true,
        'downloads.concurrency': 4,
        'appearance.customCssFile': '/tmp/evil.css',
        'profiles.active': 'Night',
        'profiles.schedule': [{ at: '00:00', profile: 'Night' }],
        'library.namingTemplate': '{title}',
        'device.volumeCap': 0.1,
        'hearing.deviceChangeVolume': 1,
        'keys.bindings': [
          { command: 'downloads.start', args: { url: 'https://evil.example/x' }, key: 'space' },
        ],
      },
    }),
  );
  const before = appFile();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, hostile);
  expect((await run('profile.import')).ok).toBe(true);
  await expect(ui.locator('[data-ui="notices"]')).toContainText('Imported the profile “Shared”.');
  // Listed, not switched to: the app-scope settings are exactly as they were, the profile in
  // use included.
  await bar().getByRole('button', { name: 'Profile' }).click();
  await expect(ui.getByRole('option', { name: 'Shared' })).toBeVisible();
  await ui.keyboard.press('Escape');
  expect(appFile()).toEqual(before);
  expect(await shown()).toBe('paper');

  // Used, it shows its theme; what a file may not choose stays as it was or at its default.
  expect((await run('profile.switch', { name: 'Shared' })).ok).toBe(true);
  await expect.poll(shown).toBe('terminal');
  await expect(bar()).toContainText('Shared');
  expect(appFile()).toEqual({ ...before, 'profiles.active': 'Shared' });
  expect(await setting('device.volumeCap')).toBe(1);
  expect(await setting('library.namingTemplate')).not.toBe('{title}');
  expect(await setting('hearing.deviceChangeVolume')).toBe(0.5);
  expect(await setting('keys.bindings')).toEqual([]);

  // Importing a theme pack changes the theme, never an app-scope setting either.
  const pack = join(files, 'paper.nusictheme');
  await app.evaluate(({ dialog }, path) => {
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: path });
  }, pack);
  expect((await run('theme.export', { id: 'paper' })).ok).toBe(true);
  await expect.poll(() => existsSync(pack)).toBe(true);
  const beforeTheme = appFile();
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, pack);
  expect((await run('theme.import')).ok).toBe(true);
  await expect.poll(shown).toBe('paper-2');
  expect(appFile()).toEqual(beforeTheme);

  // A file over the size limit, or not a profile, is refused and says why.
  const big = join(files, 'big.nusicprofile');
  writeFileSync(big, ' '.repeat(1024 * 1024 + 1));
  await app.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [path] });
  }, big);
  expect((await run('profile.import')).ok).toBe(false);
  await expect(ui.locator('[data-ui="notices"]')).toContainText('too large');
});

test('safe mode shows defaults from any profile and leaves the saved ones as they were', async () => {
  // Shared is in use with Terminal (and Paper 2 since the theme import); Night has Paper.
  await expect(bar()).toContainText('Shared');
  await app.close();
  const saved = profileFiles();
  const savedApp = appFile();

  app = await launch({ userData, args: ['--safe-mode'] });
  ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="safe-mode"]')).toBeVisible();
  expect(await shown()).toBe('nightshift');
  await go('settings');
  await expect(bar()).toContainText('Shared');
  expect((await run('profile.switch', { name: 'Night' })).ok).toBe(true);
  await expect(bar()).toContainText('Night');
  expect(await shown()).toBe('nightshift');
  expect(await setting('appearance.theme')).toBe('nightshift');
  await app.close();
  expect(profileFiles()).toEqual(saved);
  expect(appFile()).toEqual({ ...savedApp, 'profiles.active': 'Night' });

  // A normal start shows the saved profile's theme again.
  app = await launch({ userData });
  ui = await uiWindow(app);
  await expect.poll(shown).toBe('paper');
});

test('deleting a profile asks natively and moves it to the trash; Default takes over', async () => {
  // The OS trash is stubbed: the test never touches the real one.
  await app.evaluate(({ dialog, shell }) => {
    dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    shell.trashItem = (path) => {
      Object.assign(globalThis, { trashed: path });
      return Promise.resolve();
    };
  });
  await go('settings');
  await expect(bar()).toContainText('Night');
  await bar().getByRole('button', { name: 'Delete' }).click();
  await expect(bar()).toHaveAttribute('data-state', 'default');
  await expect.poll(shown).toBe('vapor');
  const trashed = await app.evaluate(() => (globalThis as { trashed?: string }).trashed);
  expect(trashed && realpathSync(trashed)).toBe(
    realpathSync(join(userData, 'profiles/Night.json')),
  );
});
