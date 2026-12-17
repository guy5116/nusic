// Milestone 3.1 (phase-3-import-matching.md): a playlist file becomes a playlist in its own
// order, matched against the library only, with greyed ghost rows for songs the library lacks.
// The column screen maps a CSV whose header names nothing it knows. Paths and URLs in a playlist
// are never opened or fetched (security.md threat 19): a local server counts requests.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 12;

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let base: string;
let library: { id: number; title: string; artist: string }[];

test.beforeAll(async () => {
  base = mkdtempSync(join(tmpdir(), 'nusic-e2e-imports-'));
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
  await pick(music);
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
  library = await ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const rows = await window.nusic.library.rows({ ids: list.ok ? list.value.ids : [] });
    return rows.ok ? rows.value.rows : [];
  });
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** The next native open dialog answers `file`. */
const pick = (file: string): Promise<void> =>
  app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, file);

const sessions = async () => {
  const r = await ui.evaluate(() => window.nusic.imports.list({}));
  return r.ok ? r.value.sessions : [];
};

const quote = (s: string): string => `"${s.replace(/"/gu, '""')}"`;

test('a CSV becomes a playlist in its order, with ghost rows for songs the library lacks', async () => {
  const [a, b, c, d] = library;
  if (!a || !b || !c || !d) throw new Error('library');
  const ghostA = { title: 'Paper Lantern 7', artist: 'Nobody Known' };
  const ghostB = { title: 'Velvet Orbit 9', artist: 'Nobody Known' };
  const order = [c, ghostA, a, d, ghostB, b];
  // A header that names nothing the detector knows: the column screen asks.
  const file = join(base, 'Road Trip.csv');
  writeFileSync(
    file,
    ['Lied,Wer', ...order.map((s) => `${quote(s.title)},${quote(s.artist)}`)].join('\r\n'),
  );
  await pick(file);
  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  await ui.getByRole('button', { name: 'Choose a file…' }).click();
  const draft = ui.locator('[data-ui="import-draft"]');
  await expect(draft).toBeVisible();
  await expect(draft.getByRole('table')).toContainText(ghostA.title);
  const start = draft.getByRole('button', { name: 'Import', exact: true });
  await expect(start).toBeDisabled();

  // An artist column alone is not enough: Import waits for the title.
  await ui.locator('[data-ui="import-column-artist"] button').click();
  await ui.getByRole('option', { name: 'Wer' }).click();
  await expect(start).toBeDisabled();
  await ui.locator('[data-ui="import-column-title"] button').click();
  await ui.getByRole('option', { name: 'Lied' }).click();
  await expect(start).toBeEnabled();
  // Looking on YouTube is on by default (3.2); this import stays with the library.
  const label = 'Look for the songs you don’t have on YouTube';
  const search = draft.getByRole('checkbox', { name: label });
  await expect(search).toBeChecked();
  await draft.getByText(label).click();
  await expect(search).not.toBeChecked();
  await start.click();

  // One playlist opens, filling in.
  await expect.poll(() => ui.evaluate(() => window.location.hash)).toMatch(/^#\/playlist\/\d+$/u);
  await expect
    .poll(async () => (await sessions()).map((s) => [s.name, s.status, s.owned, s.missing]))
    .toEqual([['Road Trip', 'done', 4, 2]]);
  const rows = ui.locator('[data-ui="playlist-view"] [data-ui="track-row"]');
  await expect(rows).toHaveCount(6);
  await expect
    .poll(() =>
      rows.evaluateAll((els) =>
        els
          .sort((x, y) => Number(x.dataset.index) - Number(y.dataset.index))
          .map((el) => (el.hasAttribute('data-missing') ? 'ghost' : 'track')),
      ),
    )
    .toEqual(['track', 'ghost', 'track', 'track', 'ghost', 'track']);
  await expect(rows.nth(1)).toContainText(ghostA.title);
  await expect(rows.nth(1).getByLabel('Not in your library')).toBeVisible();
  await expect(ui.locator('[data-ui="playlist-view"] header')).toContainText(
    '2 not in your library',
  );
  const id = Number((await ui.evaluate(() => window.location.hash)).split('/').pop());
  const tracks = await ui.evaluate((i) => window.nusic.playlists.get({ id: i }), id);
  expect(tracks.ok ? tracks.value.playlist?.trackIds : null).toEqual([
    c.id,
    null,
    a.id,
    d.id,
    null,
    b.id,
  ]);

  // The import view lists it, with a way back to the playlist.
  await ui.evaluate(() => {
    window.location.hash = '#/imports';
  });
  const session = ui.locator('[data-ui="import-session"]');
  await expect(session).toHaveAttribute('data-state', 'done');
  await expect(session).toContainText('4 in your library · 2 not found');
});

test('paths and URLs in a playlist are never opened or fetched', async () => {
  let hits = 0;
  const server = createServer((_req, res) => {
    hits++;
    res.end('#EXTM3U\n');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
    const outside = join(base, 'outside.mp3');
    writeFileSync(outside, Buffer.alloc(4096));
    const file = join(base, 'hostile.m3u8');
    writeFileSync(
      file,
      [
        '#EXTM3U',
        `${url}/a.mp3`,
        `#EXTINF:100,Nobody - ${url}/b.m3u8`,
        `${url}/b.m3u8`,
        pathToFileURL(outside).href,
        outside,
        '../../../../etc/passwd',
      ].join('\n'),
    );
    await pick(file);
    const before = await sessions();
    const r = await dispatch('import.chooseFile');
    expect(r.ok).toBe(true);
    const listed = await ui.evaluate(() => window.nusic.imports.list({}));
    const token = listed.ok ? listed.value.draft?.token : undefined;
    expect(token).toBeDefined();
    await dispatch('import.start', { token });
    await expect
      .poll(async () => (await sessions()).length > before.length && (await sessions())[0]?.status)
      .toBe('done');
    expect((await sessions())[0]).toMatchObject({ total: 5, owned: 0, missing: 5 });
    // Long enough for a stray request to arrive.
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(hits).toBe(0);
    const roots = await ui.evaluate(() => window.nusic.library.roots({}));
    expect(roots.ok ? roots.value.tracks : 0).toBe(TRACKS);
  } finally {
    server.close();
  }
});
