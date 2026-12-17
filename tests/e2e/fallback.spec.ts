// Fallback playback (phase-4 §4.4): ALAC, AIFF, WMA and WavPack, which Chromium can't decode,
// are indexed as tracks and play from an ffmpeg transcode in the app cache. Without ffmpeg they
// are listed as needing it, and playing one says why it can't.
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { provideFfmpeg } from '../fixtures/fake-tools/install';
import { engineWindow, launch, uiWindow } from './launch';

const fallbackDir = join(import.meta.dirname, '../fixtures/generated/fallback');
const FILES = ['alac.m4a', 'aiff.aiff', 'wma.wma', 'wavpack.wv'];

function library(): string {
  const music = mkdtempSync(join(tmpdir(), 'nusic-e2e-fallback-'));
  for (const f of FILES) copyFileSync(join(fallbackDir, f), join(music, f));
  return music;
}

async function scan(app: ElectronApplication, ui: Page, music: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, music);
  const added = await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  expect(added.ok).toBe(true);
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        const root = r.ok ? r.value.roots[0] : undefined;
        return root?.scan === null && root.tracks;
      },
      { timeout: 30_000 },
    )
    .toBe(FILES.length);
}

async function play(ui: Page, trackId: number): Promise<void> {
  const r = await ui.evaluate(
    (id) =>
      window.nusic.commands.dispatch({
        id: 'queue.playContext',
        args: { source: { kind: 'tracks', name: '' }, trackIds: [id], index: 0 },
        origin: 'palette',
      }),
    trackId,
  );
  expect(r.ok).toBe(true);
}

const titles = async (ui: Page): Promise<Map<string, number>> => {
  const list = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  if (!list.ok) throw new Error(list.error.code);
  const rows = await ui.evaluate(
    (ids) => window.nusic.library.trackSummaries({ ids }),
    list.value.ids,
  );
  if (!rows.ok) throw new Error(rows.error.code);
  return new Map(rows.value.tracks.map((t) => [t.title, t.id]));
};

test('ALAC, AIFF, WMA and WavPack play from a transcode; the originals are untouched', async () => {
  test.setTimeout(90_000);
  const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  await provideFfmpeg(userData);
  const music = library();
  const app = await launch({ userData });
  try {
    const ui = await uiWindow(app);
    const engine = await engineWindow(app);
    await scan(app, ui, music);
    const ids = await titles(ui);
    for (const f of FILES) {
      const title = `Fallback ${f.slice(0, f.indexOf('.'))}`;
      const id = ids.get(title);
      if (id === undefined) throw new Error(`${title} not indexed: ${JSON.stringify([...ids])}`);
      await play(ui, id);
      await expect
        .poll(
          async () => {
            const s = await engine.evaluate(() => window.nusicEngineDebug.state());
            return s.trackId === id && !s.paused && s.currentTime > 0.5;
          },
          { message: f, timeout: 20_000 },
        )
        .toBe(true);
      // The tone is heard, not silence.
      await expect
        .poll(() => engine.evaluate(() => window.nusicEngineDebug.level()), { message: f })
        .toBeGreaterThan(0.05);
    }
    // One transcode each in the cache; the library's files are as they were.
    const cached = readdirSync(join(userData, 'cache', 'fallback'));
    expect(cached.filter((n) => n.endsWith('.flac'))).toHaveLength(3);
    expect(cached.filter((n) => n.endsWith('.opus'))).toHaveLength(1);
    for (const f of FILES)
      expect(readFileSync(join(music, f)).equals(readFileSync(join(fallbackDir, f))), f).toBe(true);
  } finally {
    await app.close();
  }
});

test('without ffmpeg they are listed as needing it, and playing one says so', async () => {
  // ffmpeg is found on PATH on Linux and macOS; Windows CI's isn't usable as it is (install.ts).
  const noTools = mkdtempSync(join(tmpdir(), 'nusic-e2e-path-'));
  const app = await launch(process.platform === 'win32' ? {} : { env: { PATH: noTools } });
  try {
    const ui = await uiWindow(app);
    await scan(app, ui, library());
    await ui.evaluate(() => {
      window.location.hash = '#/folders';
    });
    const issues = ui.locator('[data-ui="scan-issues"]').getByRole('option');
    await expect(issues).toHaveCount(FILES.length);
    await expect(issues.filter({ hasText: 'wma.wma' })).toContainText('Needs ffmpeg to play');
    const ids = await titles(ui);
    await play(ui, ids.get('Fallback aiff') ?? 0);
    await expect(ui.locator('[data-ui="notices"]')).toContainText('ffmpeg, which isn’t available');
  } finally {
    await app.close();
  }
});
