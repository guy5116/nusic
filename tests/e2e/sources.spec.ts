// Milestone 3.5 (phase-3 §3.5): the other import sources on Import playlists. A Deezer link and
// ListenBrainz playlists are read from fake APIs (tests/fixtures/sources.ts) answered on the net
// client's own session, so nothing reaches a real host; an Apple Music library export is chosen
// as a file. Each becomes a normal import draft, then playlists of ghost rows (the library is
// empty), keeping where it came from for linking.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { itunesLibrary, songs } from '../fixtures/playlists';
import {
  DEEZER_ID,
  DEEZER_SONGS,
  installFakeSources,
  LB_LISTS,
  LB_TOKEN,
} from '../fixtures/sources';
import { launch, uiWindow } from './launch';

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;

test.beforeAll(async () => {
  app = await launch();
  await installFakeSources(app);
  ui = await uiWindow(app);
});

test.afterAll(async () => {
  await app.close();
});

const fromSource = (source: string) =>
  ui.evaluate(
    (s) =>
      window.nusic.commands.dispatch({
        id: 'import.fromSource',
        args: { source: s },
        origin: 'palette',
      }),
    source,
  );

const sessions = async () => {
  const r = await ui.evaluate(() => window.nusic.imports.list({}));
  return r.ok ? r.value.sessions : [];
};

test('a Deezer playlist link becomes a playlist of ghost rows', async () => {
  await fromSource('deezer');
  const card = ui.locator('[data-ui="source-deezer"]');
  const field = card.locator('[data-ui="source-deezer-link"] input');
  await expect(field).toBeFocused();
  await expect(card).toContainText('api.deezer.com');

  // A short link is turned away on the card; nothing is sent.
  await field.fill('https://deezer.page.link/abcdef');
  await card.getByRole('button', { name: 'Read playlist' }).click();
  await expect(card.getByRole('alert')).toContainText('isn’t a Deezer playlist link');

  await field.fill(`https://www.deezer.com/en/playlist/${DEEZER_ID}`);
  await card.getByRole('button', { name: 'Read playlist' }).click();
  const draft = ui.locator('[data-ui="import-draft"]');
  await expect(draft).toContainText('Deezer');
  await expect(draft).toContainText('Night Owl');
  // An episode and an unreadable entry are left out and counted.
  await expect(draft).toContainText(`${(DEEZER_SONGS.length - 2).toLocaleString('en')} songs`);
  await expect(draft).toContainText('2 entries left out');
  await draft.getByRole('button', { name: 'Import', exact: true }).click();

  await expect.poll(async () => (await sessions())[0]?.status, { timeout: 30_000 }).toBe('done');
  const [s] = await sessions();
  expect(s).toMatchObject({
    format: 'deezer',
    source: `deezer:playlist:${DEEZER_ID}`,
    name: 'Late Night Drive',
    total: DEEZER_SONGS.length - 2,
    missing: DEEZER_SONGS.length - 2,
  });
});

test('ListenBrainz playlists are read with the Scrobbling page’s connection', async () => {
  await fromSource('listenbrainz');
  const card = ui.locator('[data-ui="source-listenbrainz"]');
  await expect(card).toHaveAttribute('data-state', 'off');
  await card.getByRole('button', { name: 'Connect ListenBrainz…' }).click();
  const token = ui.locator('[data-ui="scrobble-listenbrainz"] input').first();
  await expect(token).toBeFocused();
  await token.fill(LB_TOKEN);
  await ui
    .locator('[data-ui="scrobble-listenbrainz"]')
    .getByRole('button', { name: 'Connect ListenBrainz' })
    .click();
  await expect(ui.locator('[data-ui="scrobble-listenbrainz"]')).toContainText('night owl');

  await fromSource('listenbrainz');
  await expect(card).toHaveAttribute('data-state', 'connected');
  const rows = card.locator('[data-ui="listenbrainz-playlist"]');
  await expect(rows).toHaveCount(LB_LISTS.length);
  await expect(rows.last()).toContainText('Made for you by troi-bot');
  const [rainy, gone] = LB_LISTS;
  await rows.getByText(rainy?.title ?? '', { exact: true }).click();
  await rows.getByText(gone?.title ?? '', { exact: true }).click();
  await card.getByRole('button', { name: 'Read 2 playlists' }).click();

  // The playlist deleted since it was listed is named in a notice; the other is read.
  await expect(ui.locator('[data-ui="notices"]')).toContainText('gone from ListenBrainz');
  const draft = ui.locator('[data-ui="import-draft"]');
  await expect(draft).toContainText('ListenBrainz');
  await expect(draft).toContainText(`${String(rainy?.songs.length)} songs`);
  await draft.getByRole('button', { name: 'Import', exact: true }).click();
  await expect
    .poll(async () => (await sessions()).find((x) => x.format === 'listenbrainz')?.status, {
      timeout: 30_000,
    })
    .toBe('done');
  const s = (await sessions()).find((x) => x.format === 'listenbrainz');
  expect(s).toMatchObject({
    name: rainy?.title,
    source: `listenbrainz:playlist:${rainy?.id ?? ''}`,
    total: rainy?.songs.length,
  });
});

test('an Apple Music library export becomes one playlist per playlist of the user', async () => {
  const file = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-apple-')), 'Library.xml');
  const road = songs(5, 31);
  writeFileSync(
    file,
    itunesLibrary([
      { name: 'Road', songs: road },
      { name: 'Gym', songs: road.slice(0, 2) },
    ]),
  );
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);
  await fromSource('apple');
  const card = ui.locator('[data-ui="source-apple"]');
  const choose = card.getByRole('button', { name: 'Choose the exported file…' });
  await expect(choose).toBeFocused();
  await choose.click();

  const draft = ui.locator('[data-ui="import-draft"]');
  await expect(draft).toContainText('Apple Music library');
  await expect(draft).toContainText('Library.xml');
  await draft.getByRole('button', { name: 'Import 2 playlists' }).click();
  await expect
    .poll(
      async () =>
        (await sessions())
          .filter((x) => x.format === 'itunes' && x.status === 'done')
          .map((x) => [x.name, x.total])
          .sort(),
      { timeout: 30_000 },
    )
    .toEqual([
      ['Gym', 2],
      ['Road', 5],
    ]);
});
