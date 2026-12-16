// Milestone 1.1 exit criteria (phase-1-library-playback.md): the 2,000-track fixture scans
// within the testing.md budget through the real utility process, and an unchanged rescan
// writes no rows. Also: the watcher, the Couldn't import list and nusic-media by track ID.
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { APP_NAME } from '../../src/shared/constants';
import type { RequestOutput } from '../../src/shared/ipc/contract';
import { engineWindow, fixtureDir, launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
type Roots = RequestOutput<'library.roots'>;

async function pick(app: ElectronApplication, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, dir);
}

async function roots(ui: Page): Promise<Roots> {
  const r = await ui.evaluate(() => window.nusic.library.roots({}));
  if (!r.ok) throw new Error(r.error.code);
  return r.value;
}

async function command(ui: Page, id: string, args: unknown): Promise<void> {
  const r = await ui.evaluate(
    ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }),
    [id, args] as const,
  );
  expect(r.ok, id).toBe(true);
}

/** Waits until the root has a scan summary newer than `after`. */
async function scanned(ui: Page, rootIndex: number, after = 0): Promise<Roots['roots'][number]> {
  let found: Roots['roots'][number] | undefined;
  await expect
    .poll(
      async () => {
        const r = (await roots(ui)).roots[rootIndex];
        found = r;
        return r?.lastScan && r.scan === null ? r.lastScan.at > after : false;
      },
      { timeout: 30_000, intervals: [50] },
    )
    .toBe(true);
  if (!found) throw new Error('no root');
  return found;
}

test('library folders: 2,000-track scan budget, no-op rescan, watcher, media by ID', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-library-'));
  const music = join(dir, 'Music');
  const gen = spawnSync(
    process.execPath,
    [
      join(repo, 'node_modules/tsx/dist/cli.mjs'),
      'scripts/gen-library.ts',
      '--tracks',
      '2000',
      '--out',
      music,
    ],
    { cwd: repo, encoding: 'utf8' },
  );
  expect(gen.status, gen.stderr).toBe(0);
  mkdirSync(join(music, 'odd'));
  writeFileSync(join(music, 'odd/old.wma'), 'not supported yet');
  copyFileSync(
    join(repo, 'tests/fixtures/generated/hostile/playlist-as-audio.mp3'),
    join(music, 'odd/playlist.mp3'),
  );
  const tone = join(dir, 'Tone');
  mkdirSync(tone);
  copyFileSync(join(fixtureDir, 'tone-440.wav'), join(tone, 'tone.wav'));

  const app = await launch();
  try {
    const ui = await uiWindow(app);

    // Scan pass 1, including the utility process start: ≤ 10 s (testing.md §8).
    await pick(app, music);
    const started = Date.now();
    await command(ui, 'library.addFolder', { mode: 'watched' });
    const first = await scanned(ui, 0);
    const elapsed = Date.now() - started;
    console.log(
      `scan pass 1: ${String(first.tracks)} tracks in ${String(elapsed)} ms ` +
        `(main-side ${String(first.lastScan?.ms)} ms)`,
    );
    expect(elapsed).toBeLessThanOrEqual(10_000);
    expect(first).toMatchObject({ tracks: 2000, missing: 0, issues: 2, available: true });
    expect((first.lastScan?.total ?? 0) / ((first.lastScan?.ms ?? 1) / 1000)).toBeGreaterThan(300);

    // An unchanged rescan writes no rows. Thumbnails from the first scan finish first: their
    // writes share the connection, and so the rescan's count, when they land during it.
    await expect
      .poll(
        async () => {
          const d = await ui.evaluate(() => window.nusic.diagnostics.get({}));
          return d.ok ? d.value.library.covers.pending : -1;
        },
        { timeout: 30_000 },
      )
      .toBe(0);
    await command(ui, 'library.rescan', { rootId: first.id });
    const again = await scanned(ui, 0, first.lastScan?.at);
    expect(again.lastScan).toMatchObject({
      added: 0,
      updated: 0,
      moved: 0,
      missing: 0,
      changes: 0,
    });

    // A second root; its one track gets the next ID and is served by ID from the library.
    await pick(app, tone);
    await command(ui, 'library.addFolder', { mode: 'watched' });
    await scanned(ui, 1);
    const engine = await engineWindow(app);
    const head = (id: number): Promise<[number, string | null]> =>
      engine.evaluate(async (n) => {
        const res = await fetch(`nusic-media://track/${String(n)}`, { method: 'HEAD' });
        return [res.status, res.headers.get('Content-Type')] as [number, string | null];
      }, id);
    expect(await head(2001)).toEqual([200, 'audio/wav']);
    expect(await head(99_999)).toEqual([404, null]);

    // Removing the root stops serving it; its track stays in the database (missing).
    const toneRoot = (await roots(ui)).roots[1];
    await command(ui, 'library.removeFolder', { rootId: toneRoot?.id });
    expect((await roots(ui)).roots).toHaveLength(1);
    expect((await head(2001))[0]).toBe(404);

    // The watcher picks up a new file without a manual rescan.
    copyFileSync(join(fixtureDir, 'sine-cbr.mp3'), join(music, 'odd/new.mp3'));
    await expect
      .poll(async () => (await roots(ui)).roots[0]?.tracks, { timeout: 20_000 })
      .toBe(2001);

    // The folder view lists both roots' state and every file it couldn't import.
    await ui.evaluate(() => {
      window.location.hash = '#/folders';
    });
    await expect(ui.locator('[data-ui="library-root"]')).toHaveCount(1);
    await expect(ui.getByTestId('root-count')).toHaveText('2,001 songs');
    const issues = ui.locator('[data-ui="scan-issues"]').getByRole('option');
    await expect(issues).toHaveCount(2);
    await expect(issues.filter({ hasText: 'odd/old.wma' })).toContainText(
      'Format not supported yet',
    );
    await expect(issues.filter({ hasText: 'odd/playlist.mp3' })).toContainText('Not an audio file');
    await ui.screenshot({ path: join(repo, '.artifacts/e2e/library-folders.png') });

    // Diagnostics reports how roots are watched.
    await ui.evaluate(() => {
      window.location.hash = '#/diagnostics';
    });
    await expect(ui.getByTestId('diagnostics.roots')).toHaveText('1');
    await expect(ui.getByTestId('diagnostics.watched')).toHaveText('1');
  } finally {
    await app.close();
  }
});

test('overlapping folders are refused with a message', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-e2e-overlap-'));
  mkdirSync(join(dir, 'inner'));
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await pick(app, dir);
    await command(ui, 'library.addFolder', { mode: 'watched' });
    await scanned(ui, 0);
    await pick(app, join(dir, 'inner'));
    await ui.evaluate(() => {
      window.location.hash = '#/folders';
    });
    await ui.getByRole('button', { name: 'Add a folder…' }).click();
    await expect(ui.getByRole('alert')).toContainText("Library folders can't overlap");
    expect((await roots(ui)).roots).toHaveLength(1);

    // The new channel and commands validate their input; a path is never accepted from a renderer.
    expect(
      await ui.evaluate(() => window.nusic.library.issues({ offset: 0, limit: 5000 })),
    ).toMatchObject({ ok: false, error: { code: 'IPC_INVALID' } });
    for (const args of [{ mode: 'portable' }, { mode: 'watched', path: '/etc' }, { rootId: -1 }]) {
      const id = 'rootId' in args ? 'library.removeFolder' : 'library.addFolder';
      const r = await ui.evaluate(
        ([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }),
        [id, args] as const,
      );
      if ('path' in args) expect((await roots(ui)).roots.map((x) => x.name)).not.toContain('etc');
      else expect(r).toMatchObject({ ok: false, error: { code: 'CMD_INVALID_ARGS' } });
    }
  } finally {
    await app.close();
  }
});

test('the managed folder is created only when asked for, then added as managed', async () => {
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await app.evaluate(({ app: a }, p) => {
      a.setPath('music', p);
    }, music);
    expect(existsSync(join(music, APP_NAME))).toBe(false);

    // Inside a watched Music folder it is refused, and no empty folder is left (ADR-037).
    await pick(app, music);
    await command(ui, 'library.addFolder', { mode: 'watched' });
    const watched = await scanned(ui, 0);
    const refused = await ui.evaluate(() =>
      window.nusic.commands.dispatch({
        id: 'library.addFolder',
        args: { mode: 'managed' },
        origin: 'menu',
      }),
    );
    expect(refused).toMatchObject({ ok: false, error: { code: 'ROOT_OVERLAP' } });
    expect(existsSync(join(music, APP_NAME))).toBe(false);
    await command(ui, 'library.removeFolder', { rootId: watched.id });

    await command(ui, 'library.addFolder', { mode: 'managed' });
    const root = await scanned(ui, 0);
    expect(existsSync(join(music, APP_NAME))).toBe(true);
    expect(root).toMatchObject({ name: APP_NAME, mode: 'managed' });
    expect((await roots(ui)).hasManaged).toBe(true);
  } finally {
    await app.close();
  }
});
