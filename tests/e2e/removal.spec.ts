// Milestone 4.9 (phase-4 §4.9, "Deletion wording everywhere"; ADR-200–203): "Remove from library"
// from the song menu takes a song out and a rescan leaves its file out, until Undo; "Delete file…"
// from the Stats page's top songs asks natively, moves the file to the trash and leaves a ghost in
// its playlist, and Undo puts the row back; a selection goes through its command after a question,
// and Library folders brings it back. The OS trash is stubbed: the file moves to a temp folder.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { writePlays } from '../fixtures/plays';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 4;

test.describe.configure({ mode: 'serial' });

let app: ElectronApplication;
let ui: Page;
let music: string;
let trash: string;
let songs: { id: number; title: string; artist: string; album: string }[];

const dispatch = (id: string, args: unknown = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);
const roots = async () => {
  const r = await ui.evaluate(() => window.nusic.library.roots({}));
  if (!r.ok) throw new Error('roots');
  return r.value;
};
const notices = () => ui.locator('[data-ui="notices"]');
const menu = () => ui.locator('[data-ui="context-menu"]');

test.beforeAll(async () => {
  const base = mkdtempSync(join(tmpdir(), 'nusic-e2e-removal-'));
  music = join(base, 'Music');
  trash = join(base, 'Trash');
  mkdirSync(trash);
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
  await app.evaluate(
    ({ dialog, shell }, [folder, bin]) => {
      const fs = process.getBuiltinModule('node:fs');
      const path = process.getBuiltinModule('node:path');
      const g = globalThis as { asked?: unknown[]; trashed?: string[] };
      g.asked = [];
      g.trashed = [];
      dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
      dialog.showMessageBox = (...args: unknown[]) => {
        g.asked?.push(args.at(-1));
        return Promise.resolve({ response: 0, checkboxChecked: false });
      };
      shell.trashItem = (file) => {
        g.trashed?.push(file);
        fs.renameSync(file, path.join(bin, path.basename(file)));
        return Promise.resolve();
      };
    },
    [music, trash] as const,
  );
  await dispatch('library.addFolder', { mode: 'watched' });
  await expect.poll(async () => (await roots()).tracks, { timeout: 30_000 }).toBe(TRACKS);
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

test('Remove from library: the song leaves, a rescan keeps its file out, and Undo brings it back', async () => {
  const song = songs[0];
  if (!song) throw new Error('no songs');
  await ui.evaluate(() => {
    location.hash = '#/songs';
  });
  const row = ui
    .getByRole('grid', { name: 'Songs' })
    .getByRole('row')
    .filter({ hasText: song.title });
  await row.click({ button: 'right' });
  await menu().getByRole('menuitem', { name: 'Remove from library' }).click();
  await expect(notices()).toContainText('Removed 1 song from the library.');
  await expect(row).toHaveCount(0);
  expect(await roots()).toMatchObject({ tracks: TRACKS - 1 });
  // One song: no question; the file is untouched.
  expect(await app.evaluate(() => (globalThis as { asked?: unknown[] }).asked)).toEqual([]);

  const before = (await roots()).roots[0]?.lastScan?.at ?? 0;
  await dispatch('library.rescan');
  await expect
    .poll(async () => (await roots()).roots[0]?.lastScan?.at ?? 0, { timeout: 30_000 })
    .toBeGreaterThan(before);
  expect(await roots()).toMatchObject({ tracks: TRACKS - 1, roots: [{ removed: 1 }] });

  await notices().getByRole('button', { name: 'Undo' }).last().click();
  await expect(notices()).toContainText('Put 1 song back in the library.');
  await expect(row).toHaveCount(1);
  expect(await roots()).toMatchObject({ tracks: TRACKS, roots: [{ removed: 0 }] });
});

test('Delete file… from the Stats page: asked natively, trashed, its playlist row a ghost until Undo', async () => {
  // Each playlist item: its track if playable, else the ghost's title (null: a missing song).
  const song = songs[1];
  if (!song) throw new Error('no songs');
  await dispatch('playlist.create', { name: 'Keepers', trackIds: [song.id] });
  const playlist = async () => {
    const r = await ui.evaluate(() => window.nusic.playlists.list({}));
    const p = r.ok ? r.value.playlists.find((x) => x.name === 'Keepers') : undefined;
    if (!p) return null;
    const got = await ui.evaluate((id) => window.nusic.playlists.get({ id }), p.id);
    const d = got.ok ? got.value.playlist : null;
    return d ? d.trackIds.map((t, i) => t ?? d.ghosts[i]?.title ?? null) : null;
  };
  await expect.poll(playlist).toEqual([song.id]);
  await writePlays(app, [
    {
      trackId: song.id,
      snapshot: JSON.stringify({ title: song.title, artists: song.artist, album: song.album }),
      startedAt: Date.now(),
      msListened: 120_000,
      completed: true,
      source: 'local',
    },
  ]);
  await ui.evaluate(() => {
    location.hash = '#/stats';
  });
  const top = ui.locator('[data-ui="stats-tracks"] li').filter({ hasText: song.title });
  await top.locator('[data-ui="stats-song-menu"]').click();
  await menu().getByRole('menuitem', { name: 'Delete file…' }).click();
  await expect(notices()).toContainText('Moved 1 file to the trash.');
  const g = await app.evaluate(
    () =>
      globalThis as unknown as { asked: { message: string; detail: string }[]; trashed: string[] },
  );
  expect(g.asked.at(-1)?.message).toBe('Move 1 file to the trash?');
  expect(g.trashed).toHaveLength(1);
  // By real path: Windows CI's temp dir is an 8.3 short name, and the app reports the long one.
  const rel = relative(realpathSync.native(music), g.trashed[0] ?? '').replaceAll('\\', '/');
  expect(g.asked.at(-1)?.detail).toContain(rel);
  expect(existsSync(g.trashed[0] ?? '')).toBe(false);
  await expect.poll(playlist).toEqual([song.title]);
  // Stats keep the play, by its snapshot; the song has no menu any more.
  await expect(top).toHaveCount(1);
  await expect(top.locator('[data-ui="stats-song-menu"]')).toHaveCount(0);

  await notices().getByRole('button', { name: 'Undo' }).last().click();
  await expect(notices()).toContainText('Restore its file from the trash to play it.');
  // The row is the song's again, missing until its file is back from the trash.
  await expect.poll(playlist).toEqual([null]);
  const file = g.trashed[0] ?? '';
  renameSync(join(trash, basename(file)), file);
  await dispatch('library.rescan');
  await expect.poll(playlist, { timeout: 30_000 }).toEqual([song.id]);
});

test('the selection, from its command, after a native question; Library folders brings it back', async () => {
  const picked = songs.slice(2, 4);
  if (picked.length !== 2) throw new Error('no songs');
  await ui.evaluate(() => {
    location.hash = '#/songs';
  });
  const grid = ui.getByRole('grid', { name: 'Songs' });
  const rowOf = (title: string) => grid.getByRole('row').filter({ hasText: title });
  await rowOf(picked[0]?.title ?? '').click();
  await rowOf(picked[1]?.title ?? '').click({ modifiers: ['ControlOrMeta'] });
  const asked = (await app.evaluate(() => (globalThis as { asked?: unknown[] }).asked ?? []))
    .length;
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'list.removeFromLibrary',
      args: {},
      origin: 'keybinding',
    }),
  );
  await expect(notices()).toContainText('Removed 2 songs from the library.');
  const q = await app.evaluate(
    () => (globalThis as unknown as { asked: { message: string }[] }).asked,
  );
  expect(q.slice(asked).map((a) => a.message)).toEqual(['Remove 2 songs from the library?']);
  expect(await roots()).toMatchObject({ tracks: TRACKS - 2, roots: [{ removed: 2 }] });

  await ui.evaluate(() => {
    location.hash = '#/folders';
  });
  await ui.locator('[data-ui="library-root-add-back"]', { hasText: 'Bring back 2' }).click();
  await expect(notices()).toContainText('2 removed songs come back with the next scan.');
  await expect.poll(async () => (await roots()).tracks, { timeout: 30_000 }).toBe(TRACKS);
  expect(await roots()).toMatchObject({ roots: [{ removed: 0 }] });
  await expect(ui.locator('[data-ui="library-root-add-back"]')).toHaveCount(0);
});
