// Milestone 5.7: backups, update status, the privacy page and Diagnostics' report.
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import i18next from 'i18next';
import { APP_NAME } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

// The app's own words, as src/shared/i18n builds them (Playwright can't import its JSON module).
const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: JSON.parse(
        readFileSync(join(import.meta.dirname, '../../src/shared/i18n/en.json'), 'utf8'),
      ) as object,
    },
  },
  initAsync: false,
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});
const t = (key: string, options: Record<string, unknown> = {}): string => i18n.t(key, options);

interface Seen {
  asked: string[];
  copied: string[];
  restart: string[] | null;
}

/** Dialogs answer with `file` and `yes`; the clipboard and restart are recorded, not used. */
async function stub(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ app: a, clipboard, dialog }) => {
    const g = globalThis as { seen?: Seen; file?: string; yes?: boolean };
    const seen: Seen = { asked: [], copied: [], restart: null };
    g.seen = seen;
    dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: g.file ?? '' });
    dialog.showOpenDialog = () =>
      Promise.resolve({ canceled: false, filePaths: g.file ? [g.file] : [] });
    dialog.showMessageBox = (...args: unknown[]) => {
      seen.asked.push((args.at(-1) as { message: string }).message);
      return Promise.resolve({ response: g.yes ? 0 : 1, checkboxChecked: false });
    };
    clipboard.writeText = (text: string) => {
      seen.copied.push(text);
      return Promise.resolve();
    };
    a.relaunch = (o) => {
      seen.restart = o?.args ?? [];
    };
  });
}

/** Holds the restart's quit back; the returned function lets it through again. */
async function holdQuit(app: ElectronApplication): Promise<() => Promise<void>> {
  await app.evaluate(({ app: a }) => {
    const g = globalThis as { quit?: () => void };
    g.quit = a.quit.bind(a);
    a.quit = () => undefined;
  });
  return () =>
    app.evaluate(({ app: a }) => {
      const g = globalThis as { quit?: () => void };
      if (g.quit) a.quit = g.quit;
    });
}

const answer = (app: ElectronApplication, file: string, yes = false) =>
  app.evaluate(
    (_, [f, y]) => {
      Object.assign(globalThis, { file: f, yes: y });
    },
    [file, yes] as const,
  );
const seen = (app: ElectronApplication) => app.evaluate(() => (globalThis as { seen?: Seen }).seen);
const setting = async (ui: Page, id: string): Promise<unknown> => {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value[id] : undefined;
};
const run = (ui: Page, id: string, args: object) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const profiles = async (ui: Page) => {
  const r = await ui.evaluate(() => window.nusic.profiles.get({}));
  return r.ok ? r.value : null;
};
const go = (ui: Page, view: string) =>
  ui.evaluate((v) => {
    window.location.hash = `#/${v}`;
  }, view);

/** Writes Network Activity rows as the net client would: at, host, purpose, out, in, status. */
const logRows = (app: ElectronApplication, rows: (string | number | null)[][]) =>
  app.evaluate(({ app: a }, list) => {
    // Main is an ES module, so reach better-sqlite3 through createRequire.
    const path = process.getBuiltinModule('node:path');
    const req = process
      .getBuiltinModule('node:module')
      .createRequire(path.join(a.getAppPath(), 'package.json'));
    type Db = { prepare(sql: string): { run(...a: unknown[]): void }; close(): void };
    const Database = req('better-sqlite3') as new (file: string) => Db;
    const db = new Database(path.join(a.getPath('userData'), 'library.sqlite'));
    const row = db.prepare(
      'INSERT INTO net_log (at, host, purpose, bytes_out, bytes_in, status) VALUES (?, ?, ?, ?, ?, ?)',
    );
    for (const r of list) row.run(...r);
    db.close();
  }, rows);

test('settings import leaves app settings alone; a full restore asks, restarts and brings all back', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-backups-'));
  const out = mkdtempSync(join(tmpdir(), 'nusic-e2e-backup-files-'));
  let app = await launch({ userData });
  let release = (): Promise<void> => Promise.resolve();
  try {
    await stub(app);
    release = await holdQuit(app);
    const ui = await uiWindow(app);
    await go(ui, 'backups');
    const page = ui.locator('[data-ui="backups"]');
    await expect(page.getByRole('heading', { name: t('backup.title') })).toBeVisible();

    // Settings out, then changed, then read back: the profile's come back, the app's don't.
    const settingsFile = join(out, 'settings.json');
    await answer(app, settingsFile);
    await page.getByRole('button', { name: t('backup.exportSettings') }).click();
    await expect(ui.locator('[data-ui="notices"]')).toContainText('settings.json');
    await ui.evaluate(async () => {
      await window.nusic.settings.set({ id: 'playback.crossfadeSeconds', value: 6 });
      await window.nusic.settings.set({ id: 'network.offline', value: true });
    });
    await page.getByRole('button', { name: t('backup.importSettings') }).click();
    await expect.poll(() => setting(ui, 'playback.crossfadeSeconds')).toBe(0);
    expect(await setting(ui, 'network.offline')).toBe(true);
    const exported = readFileSync(settingsFile, 'utf8');
    expect(exported).not.toContain('tools.paths');
    expect(exported).not.toContain('allowLocalSources');

    // A profile travels as 6.6's .nusicprofile, from here too.
    const profileOut = join(out, 'mine.nusicprofile');
    await answer(app, profileOut);
    await page.getByRole('button', { name: t('backup.exportProfile') }).click();
    await expect.poll(() => existsSync(profileOut)).toBe(true);
    expect(readFileSync(profileOut, 'utf8')).toContain('"kind": "nusic-profile"');
    await page.getByRole('button', { name: t('backup.importProfile') }).click();
    await expect.poll(async () => (await profiles(ui))?.names).toContain('Default 2');

    // The archive: a playlist and offline mode in it; both changed afterwards. It names a classic
    // skin too, which backups leave out (ADR-543).
    await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: false }));
    await ui.evaluate(() =>
      window.nusic.settings.set({ id: 'appearance.classicSkin', value: 'a'.repeat(64) }),
    );
    await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'playlist.create',
        args: { name: 'Kept in the backup' },
        origin: 'menu',
      }),
    );
    // A profile whose name a zip entry couldn't carry, in use when the backup is made.
    await run(ui, 'profile.create', { name: 'Café ☕' });
    await go(ui, 'backups'); // a new playlist opens its page
    const archive = join(out, 'all.nusicbackup');
    await answer(app, archive);
    await page.getByRole('button', { name: t('backup.exportArchive') }).click();
    await expect(ui.locator('[data-ui="notices"]')).toContainText('all.nusicbackup');
    await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: true }));
    await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'playlist.create',
        args: { name: 'Made after the backup' },
        origin: 'menu',
      }),
    );
    await run(ui, 'profile.create', { name: 'Later' });
    await expect.poll(async () => (await profiles(ui))?.active).toBe('Later');
    await go(ui, 'backups');

    // Cancel at the native question: nothing changes, no restart.
    await page.getByRole('button', { name: t('backup.restoreArchive') }).click();
    await expect.poll(async () => (await seen(app))?.asked.length).toBe(1);
    expect((await seen(app))?.asked[0]).toMatch(/^Restore the backup from /);
    expect((await seen(app))?.restart).toBeNull();
    // Yes: a restart, which applies it.
    await answer(app, archive, true);
    await page.getByRole('button', { name: t('backup.restoreArchive') }).click();
    await expect.poll(async () => (await seen(app))?.restart).not.toBeNull();
  } finally {
    await release();
    await app.close();
  }

  app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    await expect(ui.locator('[data-ui="notices"]')).toContainText('Restored the backup from');
    expect(await setting(ui, 'network.offline')).toBe(false);
    // The skin's copy isn't here, so the setting names none.
    expect(await setting(ui, 'appearance.classicSkin')).toBeNull();
    const lists = await ui.evaluate(() => window.nusic.playlists.list({}));
    const names = lists.ok ? lists.value.playlists.map((p) => p.name) : [];
    expect(names).toContain('Kept in the backup');
    expect(names).not.toContain('Made after the backup');
    // Every profile came back; the one in use, made later, isn't in it, so Default is (6.6).
    const after = await profiles(ui);
    expect(after?.names).toEqual(expect.arrayContaining(['Default', 'Default 2', 'Café ☕']));
    expect(after?.names).not.toContain('Later');
    expect(after?.active).toBe('Default');
  } finally {
    await app.close();
  }
});

test('privacy lists integrations; local sources ask natively; Diagnostics copies a redacted report', async () => {
  const app = await launch();
  try {
    await stub(app);
    const ui = await uiWindow(app);
    await go(ui, 'privacy');
    await expect(ui.locator('[data-ui="privacy-integration"]')).toHaveCount(3);
    // Network Activity is live: rows written while the page is open show up.
    await logRows(app, [
      [Date.now() - 5000, 'musicbrainz.org', 'musicbrainz', 420, 18_000, 200],
      [Date.now(), 'discord-ipc', 'discord', 160, 0, null],
    ]);
    const activity = ui.locator('[data-ui="network-activity"] tbody tr');
    await expect(activity).toHaveCount(2);
    await expect(activity.first()).toContainText('discord-ipc');
    await expect(activity.first()).toContainText(t('privacy.purpose.discord'));
    await expect(ui.locator('[data-ui="privacy-services"] tbody tr')).toHaveCount(2);
    await expect(ui.locator('[data-ui="privacy-integration"]').first()).toHaveAttribute(
      'data-state',
      /^(off|unavailable)$/,
    );
    const local = ui
      .locator('[data-ui="local-sources"]')
      .getByRole('switch', { name: t('privacy.localSources.switch') });
    await local.click({ force: true });
    await expect
      .poll(async () => (await seen(app))?.asked)
      .toEqual([t('privacy.localSources.confirm')]);
    await expect(local).not.toBeChecked();
    await answer(app, '', true);
    await local.click({ force: true });
    await expect(local).toBeChecked();

    await go(ui, 'about');
    await expect(ui.locator('[data-ui="update-status"]')).toHaveAttribute('data-state', 'dev');

    await go(ui, 'diagnostics');
    await expect(ui.locator('[data-ui="recent-errors"]')).toBeVisible();
    await ui.getByRole('button', { name: t('diagnostics.copyReport') }).click();
    await expect.poll(async () => (await seen(app))?.copied.length).toBe(1);
    const report = (await seen(app))?.copied[0] ?? '';
    expect(report).toContain(`${APP_NAME} debug report`);
    expect(report).toContain('Recent warnings and errors');
    expect(report).not.toContain(homedir());
  } finally {
    await app.close();
  }
});

test('privacy lists each network service: its switch, what it sends, its last request (ADR-544)', async () => {
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await go(ui, 'privacy');
    const rows = ui.locator('section[aria-labelledby="privacy-online"] li');
    const state = (row: typeof rows, on: boolean) =>
      row.getByText(t(on ? 'privacy.on' : 'privacy.off'), { exact: true });
    // MusicBrainz, LRCLIB, SponsorBlock, search, ListenBrainz, Last.fm, Spotify, Deezer, AcoustID,
    // the update check and the LAN remote: each off on a new profile, in the words onboarding uses.
    await expect(rows).toHaveCount(11);
    for (const key of [
      'set.musicbrainz.desc',
      'set.lyricsOnline.desc',
      'set.sponsorblock.desc',
      'set.importSearch.desc',
      'set.scrobbleListenbrainz.desc',
      'set.scrobbleLastfm.desc',
      'spotify.sends',
      'sources.deezer.sends',
      'set.autoTag.desc',
      'set.updatesCheck.desc',
      'remote.intro',
    ])
      await expect(state(rows.filter({ hasText: t(key) }), false)).toBeVisible();
    await expect(rows.filter({ hasText: t('privacy.neverUsed') })).toHaveCount(11);

    // A lyrics lookup shows as LRCLIB's last request; turning it on shows at once.
    const lrclib = rows.filter({ hasText: t('set.lyricsOnline.label') });
    await logRows(app, [[Date.now(), 'lrclib.net', 'lyrics', 200, 2000, 200]]);
    await expect(lrclib).toContainText(t('privacy.lastUsed', { date: '' }).trim());
    await expect(rows.filter({ hasText: t('privacy.neverUsed') })).toHaveCount(10);
    await ui.evaluate(() => window.nusic.settings.set({ id: 'lyrics.online', value: true }));
    await expect(state(lrclib, true)).toBeVisible();
    // Its button opens its setting.
    await lrclib.getByRole('button', { name: t('privacy.change') }).click();
    await expect
      .poll(() => ui.evaluate(() => window.location.hash))
      .toBe('#/settings/lyrics/online');
  } finally {
    await app.close();
  }
});
