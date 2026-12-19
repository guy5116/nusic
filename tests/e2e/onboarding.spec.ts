// Milestone 7.6 (phase-7 §7.6): first-run onboarding, done with the keyboard alone, every step
// and control named; skippable, resumable, offered again by a command, never forced on an
// existing profile; and the download notice asked once, whether here or at the first download.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_NAME, TAGLINE } from '../../src/shared/constants';
import { launch, uiWindow } from './launch';

const ROLES =
  'button|switch|radio|checkbox|link|textbox|combobox|slider|spinbutton|option|menuitem';

const dispatch = (ui: Page, id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** What settings.json holds, hidden settings included. */
const appFile = (userData: string): Record<string, unknown> =>
  (JSON.parse(readFileSync(join(userData, 'settings.json'), 'utf8')) as { values: object })
    .values as Record<string, unknown>;

/** The native message box answers yes, and counts what it was asked. */
async function stubAsk(app: ElectronApplication): Promise<() => Promise<string[]>> {
  await app.evaluate(({ dialog }) => {
    const g = globalThis as { asked?: string[] };
    g.asked = [];
    dialog.showMessageBox = (...args: unknown[]) => {
      g.asked?.push((args.at(-1) as { message: string }).message);
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
  });
  return () => app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);
}

/** Presses Tab until focus is in `selector`; only the keyboard moves it. */
async function tabTo(ui: Page, selector: string): Promise<void> {
  for (let i = 0; i < 60; i++) {
    if (await ui.evaluate((s) => document.activeElement?.closest(s) !== null, selector)) return;
    await ui.keyboard.press('Tab');
  }
  throw new Error(`Tab never reached ${selector}`);
}

/** The controls in onboarding without an accessible name: none, on every step. */
async function unnamed(ui: Page): Promise<string[]> {
  const snap = await ui.locator('[data-ui="onboarding"]').ariaSnapshot();
  return snap
    .split('\n')
    .filter((l) => new RegExp(`^\\s*- (${ROLES})( \\[[^\\]]*\\])*:?$`).test(l));
}

test('onboarding is done with the keyboard alone, every step and control named', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-onboarding-'));
  const app = await launch({ userData, onboarding: true });
  const ui = await uiWindow(app);
  const asked = await stubAsk(app);
  const board = ui.locator('[data-ui="onboarding"]');
  const next = async (from: string, to: string): Promise<void> => {
    await expect(board).toHaveAttribute('data-state', from);
    await tabTo(ui, '[data-ui="onboarding-next"]');
    await ui.keyboard.press('Enter');
    await expect(board).toHaveAttribute('data-state', to);
  };
  const named = async (title: string): Promise<void> => {
    await expect(ui.getByRole('dialog', { name: title })).toBeVisible();
    await expect(ui.getByRole('heading', { level: 1, name: title })).toBeFocused();
    expect(await unnamed(ui)).toEqual([]);
  };

  await named(`Welcome to ${APP_NAME}`);
  await expect(board).toContainText(TAGLINE);
  // The app beneath is out of reach meanwhile.
  await expect(ui.locator('[data-ui="app"] > [inert]')).toHaveCount(1);
  await expect(board.locator('[aria-current="step"]')).toContainText('Step 1 of 7');
  await next('welcome', 'folders');

  await named('Where is your music?');
  await next('folders', 'tools');
  await named('Tools for downloading');
  await next('tools', 'privacy');

  // Every service is off until answered, and each says what it sends where.
  await named('What may go online?');
  const choices = board.locator('[data-ui="onboarding-choice"]');
  await expect(choices).toHaveCount(7);
  await expect(board.locator('[data-ui="onboarding-choice"][data-state="on"]')).toHaveCount(0);
  await expect(choices.first()).toContainText('musicbrainz.org');
  // A screen reader hears the host with the switch.
  await expect(choices.first().getByRole('switch')).toHaveAccessibleDescription(/musicbrainz\.org/);
  await tabTo(ui, '[data-ui="onboarding-choice"]');
  await ui.keyboard.press('Space');
  await expect(choices.first()).toHaveAttribute('data-state', 'on');
  await next('privacy', 'theme');

  // A theme applies as it is chosen: the step is its own preview.
  await named('Pick a look');
  const before = await ui.evaluate(() => document.documentElement.dataset.theme);
  await tabTo(ui, '[data-ui="onboarding-themes"]');
  await ui.keyboard.press('ArrowDown');
  await expect
    .poll(() => ui.evaluate(() => document.documentElement.dataset.theme))
    .not.toBe(before);
  await next('theme', 'legal');

  // The one notice: main's native dialog, the same the first download would show.
  await named('Before you download');
  await expect(board.locator('[data-ui="onboarding-permitted"] li')).toHaveCount(3);
  await next('legal', 'ready');
  expect(await asked()).toEqual(['Before you download']);
  await expect.poll(() => appFile(userData)['downloads.noticeAccepted']).toBe(true);
  await dispatch(ui, 'downloads.notice');
  expect(await asked()).toHaveLength(1);

  await named('You’re all set');
  await tabTo(ui, '[data-ui="onboarding-next"]');
  await ui.keyboard.press('Enter');
  await expect(board).toHaveCount(0);
  await expect(ui.locator('[data-ui="app"] > [inert]')).toHaveCount(0);
  await expect.poll(() => appFile(userData)['onboarding.step']).toBe('done');
  // The one switch turned on is on; the rest stay off.
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(all.ok && all.value).toMatchObject({
    'downloads.musicbrainz': true,
    'lyrics.online': false,
    'downloads.sponsorblock': false,
    'import.search': false,
    'scrobble.listenbrainz': false,
    'scrobble.lastfm': false,
    'updates.check': false,
  });
  await app.close();
});

test('onboarding resumes where it was left and can be skipped', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-onboarding-'));
  let app = await launch({ userData, onboarding: true });
  let ui = await uiWindow(app);
  const board = () => ui.locator('[data-ui="onboarding"]');
  await expect(board()).toHaveAttribute('data-state', 'welcome');
  await board().locator('[data-ui="onboarding-next"]').click();
  await expect(board()).toHaveAttribute('data-state', 'folders');
  await board().locator('[data-ui="onboarding-next"]').click();
  await expect(board()).toHaveAttribute('data-state', 'tools');
  await app.close();

  app = await launch({ userData, onboarding: true });
  ui = await uiWindow(app);
  const asked = await stubAsk(app);
  await expect(board()).toHaveAttribute('data-state', 'tools');
  // Leaving before the legal step still shows the notice: no first run ends without it.
  await tabTo(ui, '[data-ui="onboarding-skip"]');
  await ui.keyboard.press('Enter');
  await expect(board()).toHaveCount(0);
  expect(await asked()).toEqual(['Before you download']);
  await expect.poll(() => appFile(userData)['onboarding.step']).toBe('done');
  // Focus lands in the view, not nowhere.
  await expect
    .poll(() => ui.evaluate(() => document.activeElement?.closest('[data-ui="content"]') != null))
    .toBe(true);
  await app.close();
});

test('an existing profile is not sent through it; a command offers it again', async () => {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-onboarding-'));
  writeFileSync(
    join(userData, 'settings.json'),
    JSON.stringify({ schemaVersion: 1, values: { 'downloads.concurrency': 2 } }),
  );
  const app = await launch({ userData, onboarding: true });
  const ui = await uiWindow(app);
  await expect(ui.locator('[data-ui="sidebar"]')).toBeVisible();
  await expect(ui.locator('[data-ui="onboarding"]')).toHaveCount(0);
  await expect.poll(() => appFile(userData)['onboarding.step']).toBe('done');

  const asked = await stubAsk(app);
  await dispatch(ui, 'onboarding.open');
  const board = ui.locator('[data-ui="onboarding"]');
  await expect(board).toHaveAttribute('data-state', 'welcome');
  // Escape skips, asking the notice this profile never accepted.
  await ui.keyboard.press('Escape');
  await expect(board).toHaveCount(0);
  expect(await asked()).toEqual(['Before you download']);
  // From the palette, the notice shows again even once accepted.
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'downloads.notice', args: {}, origin: 'palette' }),
  );
  expect(await asked()).toHaveLength(2);
  await app.close();
});
