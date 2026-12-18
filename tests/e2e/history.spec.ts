// Milestone 3.7 (phase-3 §3.7): an export folder of listening history, chosen from the Stats page,
// becomes imported plays the stats count and label; Undo takes the newest import away, and Remove
// takes another after a native question. Nothing reaches a service: the files are generated.
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { extendedRow, listenLine } from '../fixtures/history';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 4;
const DAY = 86_400_000;

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let exportDir: string;

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

test.beforeAll(async () => {
  const base = mkdtempSync(join(tmpdir(), 'nusic-e2e-history-'));
  const music = join(base, 'Music');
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
  const songs = await ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const r = await window.nusic.library.rows({ ids: list.ok ? list.value.ids : [] });
    return r.ok ? r.value.rows : [];
  });
  const [a, b] = songs;
  if (!a || !b) throw new Error('no songs');
  // Within the last 30 days, so the default period shows them.
  const at = Date.now() - 3 * DAY;
  exportDir = join(base, 'my_spotify_data');
  mkdirSync(join(exportDir, 'Spotify Extended Streaming History'), { recursive: true });
  mkdirSync(join(exportDir, 'listens', '2026'), { recursive: true });
  writeFileSync(
    join(exportDir, 'Spotify Extended Streaming History', 'Streaming_History_Audio_2026.json'),
    JSON.stringify([
      extendedRow({
        ts: new Date(at).toISOString(),
        ms: 180_000,
        track: a.title,
        artist: a.artist,
      }),
      extendedRow({
        ts: new Date(at + 600_000).toISOString(),
        ms: 200_000,
        track: b.title,
        artist: b.artist,
      }),
      extendedRow({ ts: new Date(at + 900_000).toISOString(), ms: 100_000, track: 'Gone Song' }),
    ]),
  );
  writeFileSync(
    join(exportDir, 'listens', '2026', '12.jsonl'),
    listenLine({ at: at + DAY, track: a.title, artist: a.artist, durationMs: 180_000 }),
  );
  await app.evaluate(({ dialog }, folder) => {
    const g = globalThis as { asked?: string[] };
    g.asked = [];
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
    dialog.showMessageBox = (...args: unknown[]) => {
      g.asked?.push((args.at(-1) as { message?: string }).message ?? '');
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
  }, exportDir);
});

test.afterAll(async () => {
  await app.close();
});

test('an export folder becomes labelled plays; Undo and Remove take imports away', async () => {
  await dispatch('history.show');
  const view = ui.locator('[data-ui="stats"]');
  const section = view.locator('[data-ui="history"]');
  await expect(section.getByRole('heading', { level: 2 })).toBeFocused();
  await expect(section).toContainText('ws.audioscrobbler.com');
  await expect(section).toContainText('No listening history imported yet.');

  await section.locator('[data-ui="history-files"]').click();
  const imports = section.locator('[data-ui="history-import"]');
  await expect(imports).toHaveCount(2, { timeout: 20_000 });
  // Newest first: ListenBrainz was saved after Spotify.
  await expect(imports.nth(0)).toHaveAttribute('data-state', 'listenbrainz');
  await expect(imports.nth(0)).toContainText('1 play, 1 matched');
  await expect(imports.nth(1)).toHaveAttribute('data-state', 'spotify');
  await expect(imports.nth(1)).toContainText('3 plays, 2 matched');
  await expect(imports.nth(1)).toContainText('my_spotify_data');
  await expect(view.locator('[data-ui="stats-imported-note"]')).toHaveText(
    'Includes 4 plays from imported history.',
    { timeout: 10_000 },
  );
  await expect(view.locator('[data-ui="stats-plays"] dd')).toHaveText('4');
  // The song the library lacks still counts, by its snapshot.
  await expect(view.locator('[data-ui="stats-tracks"]')).toContainText('Gone Song');

  // Undo, from the import's notice, takes the newest import away.
  const notices = ui.locator('[data-ui="notices"]');
  await notices.getByRole('button', { name: 'Undo' }).last().click();
  await expect(imports).toHaveCount(1);
  await expect(view.locator('[data-ui="stats-plays"] dd')).toHaveText('3', { timeout: 10_000 });

  // Remove asks natively first.
  await imports.first().locator('[data-ui="history-remove"]').click();
  await expect(imports).toHaveCount(0);
  await expect(section).toContainText('No listening history imported yet.');
  await expect(view.locator('[data-ui="stats-imported-note"]')).toHaveCount(0, {
    timeout: 10_000,
  });
  const asked = await app.evaluate(() => (globalThis as { asked?: string[] }).asked ?? []);
  expect(asked).toEqual(['Remove the listening history imported from “my_spotify_data”?']);
});
