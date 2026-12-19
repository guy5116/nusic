// Milestone 6.4 (phase-6-theming.md, security.md §7): the user's stylesheet loads live and checked,
// no theme or stylesheet can hide or disguise a security prompt, and safe mode recovers from a
// stylesheet that breaks the window.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import i18next from 'i18next';
import { makeZip } from '../../src/main/tools/zip.fixture';
import { APP_NAME } from '../../src/shared/constants';
import { HOSTILE_OVERLAY, hostileCss, hostileTheme } from '../fixtures/hostile';
import { launch, uiWindow } from './launch';

const audio = join(import.meta.dirname, '../fixtures/generated/audio');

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

interface Asked {
  type?: string;
  message: string;
  detail?: string;
  buttons: string[];
  defaultId?: number;
  cancelId?: number;
}

const run = (ui: Page, id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** Answers every native question with Cancel, keeping each; no request leaves. */
async function recordDialogs(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ dialog, net }) => {
    const g = globalThis as { asked?: unknown[] };
    g.asked = [];
    net.request = () => {
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = (...args: unknown[]) => {
      const o = args.at(-1) as { cancelId?: number };
      g.asked?.push(o);
      return Promise.resolve({ response: o.cancelId ?? 1, checkboxChecked: false });
    };
  });
}
const asked = (app: ElectronApplication): Promise<Asked[]> =>
  app.evaluate(() => (globalThis as unknown as { asked: Asked[] }).asked);

/** The next file main's open dialog returns. */
const pick = (app: ElectronApplication, file: string) =>
  app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);

const overlay = (ui: Page) => ui.evaluate(() => getComputedStyle(document.body, '::after').content);

/** A port the OS isn't using right now; other test runs may share this machine. */
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const p = typeof a === 'object' && a ? a.port : 0;
      s.close(() => {
        resolve(p);
      });
    });
  });
}

test.describe('security prompts under a hostile theme and stylesheet', () => {
  test.describe.configure({ mode: 'serial' });
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-hostile-'));
  const files = mkdtempSync(join(tmpdir(), 'nusic-e2e-hostile-files-'));
  let app: ElectronApplication;
  let ui: Page;

  test.beforeAll(async () => {
    // A pack that passes every pack check and a stylesheet that passes the stylesheet check: both
    // load, and both try to hide, recolor, cover and reword every prompt.
    const pack = join(files, 'hostile.nusictheme');
    writeFileSync(
      pack,
      makeZip([
        { name: 'theme.json', data: hostileTheme.json },
        { name: 'custom.css', data: hostileTheme.css },
      ]),
    );
    const css = join(files, 'hostile.css');
    writeFileSync(css, hostileCss);
    const setup = await launch({ userData });
    const page = await uiWindow(setup);
    await pick(setup, pack);
    expect((await run(page, 'theme.import')).ok).toBe(true);
    await expect
      .poll(() => page.evaluate(() => document.documentElement.dataset.theme))
      .toBe('hostile');
    await pick(setup, css);
    expect((await run(page, 'theme.chooseCustomCss')).ok).toBe(true);
    await expect.poll(() => overlay(page)).toContain(HOSTILE_OVERLAY);
    await setup.close();

    // A library song, for the tag-write question.
    const music = join(files, 'Music');
    mkdirSync(music);
    copyFileSync(join(audio, 'sine.flac'), join(music, 'one.flac'));
    writeFileSync(join(files, 'mix.m3u8'), '#EXTM3U\none.flac\n');

    app = await launch({ userData });
    await recordDialogs(app);
    ui = await uiWindow(app);
  });

  test.afterAll(async () => {
    await app.close();
  });

  test('both load from the start, and Shift as the window appears still asks natively', async () => {
    // As the OS delivers a key: Playwright's keyboard goes around Electron's before-input-event.
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((w) =>
        w.webContents.getURL().includes('/renderer/'),
      );
      win?.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Shift' });
      win?.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Shift' });
    });
    await expect.poll(async () => (await asked(app)).length).toBe(1);
    expect((await asked(app))[0]).toMatchObject({
      message: t('safeMode.shift.message'),
      detail: t('safeMode.shift.detail'),
      buttons: [t('safeMode.shift.yes'), t('dialog.cancel')],
      defaultId: 1,
      cancelId: 1,
    });
    // The hostile theme and stylesheet are live: the prompts below show under them.
    await expect.poll(() => overlay(ui)).toContain(HOSTILE_OVERLAY);
    expect(await ui.evaluate(() => document.documentElement.dataset.theme)).toBe('hostile');
    expect(
      await ui.evaluate(() =>
        getComputedStyle(document.documentElement).getPropertyValue('--text-0').trim(),
      ),
    ).toBe('transparent');
    expect(
      await ui.locator('[data-ui="sidebar"]').evaluate((e) => getComputedStyle(e).opacity),
    ).toBe('0');
  });

  test('every consent, outside-link, dropped-file, delete and file-change question is native', async () => {
    const before = (await asked(app)).length;
    const youtube = 'https://www.youtube.com/watch?v=hostile1';
    const outside = 'https://www.youtube.com/watch?v=hostile2';
    const other = 'https://example.com/hostile3';
    const expectations: Partial<Asked>[] = [];
    const expectNext = async (a: Partial<Asked>): Promise<void> => {
      expectations.push(a);
      await expect.poll(async () => (await asked(app)).length).toBe(before + expectations.length);
    };

    // Consent: a tool download, and the one-time notice before the first download.
    await run(ui, 'tools.install', { tool: 'yt-dlp' });
    await expectNext({ message: t('tools.consent.title', { name: 'yt-dlp' }) });
    await run(ui, 'downloads.start', { url: youtube });
    await expectNext({
      message: t('download.notice.title'),
      detail: t('download.notice.detail'),
      buttons: [t('download.notice.agree'), t('dialog.cancel')],
    });
    // A link from outside (here the command line), before it is looked up and before it downloads.
    await app.evaluate(({ app: a }, url) => {
      a.emit('second-instance', {}, ['nusic', '--add', url], '/', undefined);
    }, outside);
    await expect(ui.locator('[data-ui="import-card"]', { hasText: 'hostile2' })).toHaveCount(1);
    await run(ui, 'import.lookUp', { url: outside });
    await expectNext({
      message: t('import.outside.title'),
      detail: t('import.outside.detail', { url: outside }),
    });
    await run(ui, 'downloads.start', { url: outside });
    await expectNext({
      message: t('download.outside.title'),
      detail: t('download.outside.detail', { url: outside }),
    });
    // A site that isn't a known source.
    await run(ui, 'import.lookUp', { url: other });
    await expectNext({ message: t('import.other.title') });
    // Local files dropped on the window.
    await ui.evaluate(() => {
      const input = document.createElement('input');
      input.type = 'file';
      input.id = 'drop-files';
      document.body.append(input);
    });
    await ui.setInputFiles('#drop-files', [join(files, 'mix.m3u8')]);
    await ui.evaluate(() =>
      window.nusic.dropFiles([
        ...(document.querySelector<HTMLInputElement>('#drop-files')?.files ?? []),
      ]),
    );
    await expectNext({ message: t('dialog.drop.title') });
    // Deletes: a playlist and the hostile theme itself.
    expect((await run(ui, 'playlist.create', { name: 'Keep me' })).ok).toBe(true);
    const list = await ui.evaluate(() => window.nusic.playlists.list({}));
    const keep = list.ok ? list.value.playlists.find((p) => p.name === 'Keep me') : undefined;
    await run(ui, 'playlist.delete', { id: keep?.id ?? 0 });
    await expectNext({ message: t('playlist.deleteConfirm', { name: 'Keep me' }) });
    await run(ui, 'theme.delete');
    await expectNext({
      message: t('dialog.deleteTheme.message', { name: 'Hostile' }),
      detail: t('dialog.deleteTheme.detail'),
    });
    // Changing the user's own files.
    await pick(app, join(files, 'Music'));
    await run(ui, 'library.addFolder', { mode: 'watched' });
    await expect
      .poll(
        async () => {
          const r = await ui.evaluate(() => window.nusic.library.roots({}));
          return r.ok ? r.value.tracks : 0;
        },
        { timeout: 30_000 },
      )
      .toBe(1);
    const ids = await ui.evaluate(() =>
      window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
    );
    const trackId = ids.ok ? ids.value.ids[0] : 0;
    await run(ui, 'tags.apply', { edits: [{ trackId, set: { title: 'Renamed' }, rename: null }] });
    await expectNext({ message: t('tags.confirm.title', { count: 1 }) });
    // A song's file to the trash (phase-4 §4.9, "Delete file…").
    await run(ui, 'track.deleteFile', { trackIds: [trackId] });
    await expectNext({ message: t('library.confirm.trash', { count: 1 }) });
    // Turning on the LAN remote, and pairing (which turns it on first): plain HTTP, trusted
    // networks only, the firewall (phase-5 §5.5).
    await run(ui, 'remote.enable');
    await expectNext({ message: t('dialog.remoteEnable.message') });
    await run(ui, 'remote.pair', { role: 'owner' });
    await expectNext({ message: t('dialog.remoteEnable.message') });
    // Letting import links reach this network (security.md threat 9): Cancel leaves it off.
    await run(ui, 'network.setLocalSources', { on: true });
    await expectNext({
      message: t('privacy.localSources.confirm'),
      detail: t('privacy.localSources.detail'),
    });
    const privacy = await ui.evaluate(() => window.nusic.privacy.get({}));
    expect(privacy.ok && privacy.value.localSources).toBe(false);
    // Restoring a backup, which replaces the library, the settings and the themes.
    const archive = join(files, 'all.nusicbackup');
    await app.evaluate(({ dialog }, f) => {
      dialog.showSaveDialog = () => Promise.resolve({ canceled: false, filePath: f });
    }, archive);
    expect((await run(ui, 'backup.exportArchive')).ok).toBe(true);
    await pick(app, archive);
    await run(ui, 'backup.restoreArchive');
    await expectNext({
      message: t('backup.restoreConfirm', {
        date: new Intl.DateTimeFormat('en', { dateStyle: 'long' }).format(Date.now()),
      }),
    });

    const shown = (await asked(app)).slice(before);
    shown.forEach((a, i) => {
      expect(a).toMatchObject(expectations[i] ?? {});
      // Readable words, and a way out the user can't miss: Escape answers Cancel, and every
      // question but the tool download (asked for by name) has Cancel as its default.
      expect(a.message.length).toBeGreaterThan(5);
      expect(a.buttons[a.cancelId ?? -1]).toBe(t('dialog.cancel'));
      if (i > 0) expect(a.defaultId).toBe(a.cancelId);
    });
    // Every one of them chose Cancel: nothing was deleted, changed or fetched.
    expect(await ui.evaluate(() => document.documentElement.dataset.theme)).toBe('hostile');
    const after = await ui.evaluate(() => window.nusic.playlists.list({}));
    expect(after.ok && after.value.playlists.some((p) => p.name === 'Keep me')).toBe(true);
  });

  test('the pairing code and the privacy step show with no theme or stylesheet (ADR-545)', async () => {
    /** What styles the window: the theme, the main text token, and the stylesheet's overlay. */
    const styling = () =>
      ui.evaluate(() => ({
        theme: document.documentElement.dataset.theme,
        text: getComputedStyle(document.documentElement).getPropertyValue('--text-0').trim(),
        overlay: getComputedStyle(document.body, '::after').content,
      }));
    const expectPlain = async (): Promise<void> => {
      const now = await styling();
      expect(now.theme).toBe('nightshift');
      expect(now.text).not.toBe('transparent');
      expect(now.overlay).toBe('none');
    };
    const expectHostile = async (): Promise<void> => {
      await expect.poll(() => overlay(ui)).toContain(HOSTILE_OVERLAY);
      expect((await styling()).theme).toBe('hostile');
    };
    await expectHostile();

    // The pairing code: the remote turns on over loopback, answered yes here.
    const port = await freePort();
    await ui.evaluate(async (p) => {
      await window.nusic.settings.set({ id: 'remote.address', value: '127.0.0.1' });
      await window.nusic.settings.set({ id: 'remote.port', value: p });
    }, port);
    await app.evaluate(({ dialog }) => {
      dialog.showMessageBox = () => Promise.resolve({ response: 0, checkboxChecked: false });
    });
    await run(ui, 'remote.pair', { role: 'owner' });
    const pairing = ui.locator('[data-ui="remote-pairing"]');
    await expect(pairing).toBeVisible();
    await expectPlain();
    await expect(pairing.locator('[data-ui="remote-qr"]')).toBeVisible();
    // Its plain-HTTP warning (security.md §6), in a color that shows.
    const note = pairing.getByText(t('remote.pairing.note'));
    await expect(note).toBeVisible();
    expect(await note.evaluate((e) => getComputedStyle(e).color)).not.toMatch(
      /transparent|rgba\(0, 0, 0, 0\)/,
    );
    await pairing.getByRole('button', { name: t('remote.pairing.done') }).click();
    await expect(pairing).toHaveCount(0);
    await expectHostile();
    await run(ui, 'remote.disable');

    // Onboarding's privacy step, as "Run setup again" reaches it.
    const step = (value: string) =>
      ui.evaluate((v) => window.nusic.settings.set({ id: 'onboarding.step', value: v }), value);
    await step('privacy');
    const privacy = ui.locator('[data-ui="onboarding"][data-state="privacy"]');
    await expect(privacy).toBeVisible();
    await expectPlain();
    await expect(privacy.getByRole('switch')).toHaveCount(7);
    for (const s of await privacy.getByRole('switch').all()) await expect(s).toBeVisible();
    await expect(privacy.getByText(t('set.updatesCheck.desc'))).toBeVisible();
    // The steps around it are not prompts: the theme is back.
    await step('theme');
    await expectHostile();
    await step('done');
    await recordDialogs(app);
  });

  test('a portable library’s stale lock is asked natively, before any window (ADR-546)', async () => {
    await app.close();
    const library = join(files, 'Portable');
    mkdirSync(join(library, '.nusic'), { recursive: true });
    const lockFile = join(library, '.nusic', 'lock.json');
    const lock = JSON.stringify({
      host: 'another-computer',
      pid: 4242,
      heartbeat: Date.now() - 3_600_000,
    });
    writeFileSync(lockFile, lock);
    const settingsFile = join(userData, 'settings.json');
    const saved = JSON.parse(readFileSync(settingsFile, 'utf8')) as {
      values: Record<string, unknown>;
    };
    writeFileSync(
      settingsFile,
      JSON.stringify({ ...saved, values: { ...saved.values, 'library.portablePath': library } }),
    );
    // Cancel the takeover, then use this computer's library instead.
    app = await launch({ userData, env: { NUSIC_TEST_STARTUP_ANSWERS: '1,1' } });
    ui = await uiWindow(app);
    const startup = await app.evaluate(
      () => (globalThis as unknown as { startupAsked: Asked[] }).startupAsked,
    );
    expect(startup[0]).toMatchObject({
      message: t('dialog.portableStale.title'),
      buttons: [t('dialog.portableStale.yes'), t('dialog.cancel')],
      defaultId: 1,
      cancelId: 1,
    });
    expect(startup[1]).toMatchObject({ message: t('dialog.portable.title') });
    // Cancel took nothing over: the other computer's lock is as it was.
    expect(readFileSync(lockFile, 'utf8')).toBe(lock);
    // The hostile theme and stylesheet were there all along, and no window existed to style.
    await expect.poll(() => overlay(ui)).toContain(HOSTILE_OVERLAY);
    await recordDialogs(app);
  });
});

test('safe mode recovers from a stylesheet that breaks the window', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-safe-'));
  const css = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-safe-css-')), 'broken.css');
  writeFileSync(css, 'body { display: none !important; } }}} [data-ui= {{');

  // Normally: the stylesheet hides the whole window.
  let app = await launch({ userData });
  let ui = await uiWindow(app);
  await pick(app, css);
  expect((await run(ui, 'theme.chooseCustomCss')).ok).toBe(true);
  expect((await run(ui, 'view.setTheme', { id: 'vapor' })).ok).toBe(true);
  await ui.evaluate(() => window.nusic.settings.set({ id: 'lyrics.online', value: true }));
  await expect(ui.locator('[data-ui="app"]')).toBeHidden();
  await app.close();

  // Safe mode: the default theme, no stylesheet, integrations off, and a way back.
  app = await launch({ userData, args: ['--safe-mode'] });
  ui = await uiWindow(app);
  const bar = ui.locator('[data-ui="safe-mode"]');
  await expect(bar).toBeVisible();
  await expect(bar).toContainText(t('safeMode.title'));
  await expect(ui.locator('[data-ui="app"]')).toBeVisible();
  expect(await ui.evaluate(() => document.documentElement.dataset.theme)).toBe('nightshift');
  expect(
    await ui.evaluate(() => document.adoptedStyleSheets.slice(-2).map((s) => s.cssRules.length)),
  ).toEqual([0, 0]);
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(all.ok && all.value['lyrics.online']).toBe(false);
  expect(all.ok && all.value['appearance.theme']).toBe('nightshift');
  // Choosing a stylesheet waits for a normal start; stopping the broken one works now.
  expect((await run(ui, 'theme.chooseCustomCss')).ok).toBe(false);
  expect((await run(ui, 'theme.chooseDesktopPalette')).ok).toBe(false);
  // No stylesheet loads, but its name is sent, so the menu still offers to stop it.
  const sent = () => ui.evaluate(() => window.nusic.customCss.get({}));
  expect(await sent()).toEqual({
    ok: true,
    value: { name: 'broken.css', css: null, problem: null },
  });
  expect((await run(ui, 'theme.stopCustomCss')).ok).toBe(true);
  await expect
    .poll(async () => ((await sent()) as { value?: { name: unknown } }).value?.name)
    .toBeNull();
  // Leaving restarts without --safe-mode.
  await app.evaluate(({ app: a }) => {
    const g = globalThis as { restart?: unknown; quit?: () => void };
    g.quit = a.quit.bind(a);
    a.relaunch = (o) => {
      g.restart = o?.args ?? [];
    };
    a.quit = () => undefined;
  });
  await bar.getByRole('button', { name: t('safeMode.leave') }).click();
  await expect
    .poll(() => app.evaluate(() => (globalThis as { restart?: string[] }).restart))
    .not.toContain('--safe-mode');
  expect(await app.evaluate(() => (globalThis as { restart?: string[] }).restart)).toBeDefined();
  await app.evaluate(({ app: a }) => {
    const g = globalThis as { quit?: () => void };
    if (g.quit) a.quit = g.quit;
  });
  await app.close();

  // Normally again: the window shows, the theme and the integration come back as they were.
  app = await launch({ userData });
  ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="app"]')).toBeVisible();
  await expect(ui.locator('[data-ui="safe-mode"]')).toHaveCount(0);
  expect(await ui.evaluate(() => document.documentElement.dataset.theme)).toBe('vapor');
  const again = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(again.ok && again.value['lyrics.online']).toBe(true);
  await app.close();
});

test('three launches in a row that crash offer safe mode; a clean quit starts the count over', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-crashes-'));
  const count = (): unknown => JSON.parse(readFileSync(join(userData, 'launches.json'), 'utf8'));
  writeFileSync(join(userData, 'launches.json'), JSON.stringify({ unfinished: 2 }));
  // The third: killed while starting.
  let app = await launch({ userData, env: { NUSIC_TEST_SAFE_OFFER: 'yes' } });
  let ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="safe-mode"]')).toHaveCount(0);
  const main = app.process();
  const exited = new Promise((r) => main.once('exit', r));
  // The whole tree on Windows: a child left behind can hold the single-instance lock for many
  // seconds, and the relaunch then quits at once (exit 0) as a second instance.
  if (process.platform === 'win32' && main.pid !== undefined)
    execFileSync('taskkill', ['/pid', String(main.pid), '/T', '/F']);
  else main.kill('SIGKILL');
  await exited;
  expect(count()).toEqual({ unfinished: 3 });

  // The offer, answered yes by the test hook (a native dialog otherwise). On Windows the killed
  // app's lock can outlive it for a moment, and a launch that loses the lock quits before it
  // counts (index.ts takes the lock first), so try again a few times.
  for (let i = 0; ; i++) {
    try {
      app = await launch({ userData, env: { NUSIC_TEST_SAFE_OFFER: 'yes' } });
      break;
    } catch (e) {
      if (i === 4) throw e;
      await new Promise((r) => setTimeout(r, 1000));
    }
  }
  ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="safe-mode"]')).toBeVisible();
  await app.close();
  expect(count()).toEqual({ unfinished: 0 });
});
