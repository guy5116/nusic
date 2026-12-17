// Milestone 4.9 (phase-4 §4.9): the listening dashboard from local history, with imported plays
// labelled, and scrobbling off until the user connects a service on the Scrobbling page. No test
// here reaches a real service: sign-in is tried in offline mode.
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { writePlays, type PlayRow } from '../fixtures/plays';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 6;

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let songs: { id: number; title: string; artist: string; album: string }[];

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-stats-')), 'Music');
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
  app = await launch();
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  await dispatch('library.addFolder', { mode: 'watched' });
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok ? r.value.tracks : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(TRACKS);
  songs = await ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const r = await window.nusic.library.rows({ ids: list.ok ? list.value.ids : [] });
    return r.ok ? r.value.rows : [];
  });
});

test.afterAll(async () => {
  await app.close();
});

test('the stats view counts local plays, labels imported ones and ranks songs', async () => {
  const [a, b] = songs;
  if (!a || !b) throw new Error('no songs');
  const now = Date.now();
  const today = new Date(now);
  const [y, m, d] = [today.getFullYear(), today.getMonth(), today.getDate()];
  const play = (s: typeof a | null, daysAgo: number, source = 'local'): PlayRow => ({
    trackId: s?.id ?? null,
    snapshot: JSON.stringify(
      s ? { title: s.title, artists: s.artist, album: s.album } : { title: 'Gone', artists: 'X' },
    ),
    // Noon on the calendar day, so midnight and daylight-saving changes don't move it.
    startedAt: daysAgo === 0 ? now : new Date(y, m, d - daysAgo, 12).getTime(),
    msListened: 120_000,
    completed: true,
    source,
  });
  await writePlays(app, [
    play(a, 0),
    play(a, 1),
    play(a, 2),
    play(b, 0),
    play(b, 40, 'import:lastfm'),
    play(null, 3),
  ]);
  await ui.getByRole('link', { name: 'Stats' }).click();
  const view = ui.locator('[data-ui="stats"]');
  await expect(view.getByRole('heading', { level: 1 })).toHaveText('Your listening');
  // 30 days by default: the imported play is older.
  await expect(view.locator('[data-ui="stats-plays"] dd')).toHaveText('5');
  await expect(view.locator('[data-ui="stats-time"] dd')).toHaveText('10 min');
  await expect(view.locator('[data-ui="stats-current"] dd')).toHaveText('4 days');
  await expect(view.locator('[data-ui="stats-imported-note"]')).toHaveCount(0);

  await view.locator('[data-ui="stats-period"]').getByText('All time').click();
  await expect(view.locator('[data-ui="stats-plays"] dd')).toHaveText('6');
  await expect(view.locator('[data-ui="stats-imported-note"]')).toHaveText(
    'Includes 1 play from imported history.',
  );
  const top = view.locator('[data-ui="stats-tracks"] li');
  await expect(top).toHaveCount(3);
  await expect(top.nth(0)).toContainText(a.title);
  await expect(top.nth(0)).toContainText('3 plays');
  await expect(top.nth(1)).toContainText(b.title);
  await expect(top.nth(1).locator('[data-ui="stats-imported"]')).toHaveText('1 imported');
  // A song gone from the library still counts, by its snapshot.
  await expect(top.nth(2)).toContainText('Gone');
  // Five plays in the last three days light up heatmap cells.
  await expect(
    view.locator('[data-ui="stats-heatmap"] td[data-level]:not([data-level="0"])'),
  ).not.toHaveCount(0);
  // An artist still in the library links to its page.
  await view.locator('[data-ui="stats-artists"] a').first().click();
  await expect(ui).toHaveURL(/#\/artist\/\d+$/);
});

test('scrobbling is off until connected, and says what it would send', async () => {
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(all.ok && all.value['scrobble.listenbrainz']).toBe(false);
  expect(all.ok && all.value['scrobble.lastfm']).toBe(false);

  await dispatch('scrobble.connect', { service: 'listenbrainz' });
  const lb = ui.locator('[data-ui="scrobble-listenbrainz"]');
  const lf = ui.locator('[data-ui="scrobble-lastfm"]');
  await expect(lb).toHaveAttribute('data-state', 'off');
  await expect(lf).toHaveAttribute('data-state', 'off');
  await expect(lb).toContainText('api.listenbrainz.org');
  await expect(lf).toContainText('ws.audioscrobbler.com');
  const token = lb.getByLabel('User token');
  await expect(token).toBeFocused();
  await expect(token).toHaveAttribute('type', 'password');

  // Offline mode refuses the check before anything is sent.
  await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: true }));
  await token.fill('6d1c9a0e-2b7f-4c3a-9e15-0f2a7c4d8b31');
  await lb.getByRole('button', { name: 'Connect ListenBrainz' }).click();
  await expect(lb.getByRole('alert')).toHaveText('Offline mode is on.');
  await expect(lb).toHaveAttribute('data-state', 'off');
  await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: false }));
});
