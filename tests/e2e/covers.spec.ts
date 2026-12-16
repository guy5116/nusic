// Milestone 1.2 exit criterion (phase-1-library-playback.md): an oversized or corrupt cover
// yields a placeholder and never reaches main's decoders. Good covers get 64/256/1024 px WebP
// thumbnails from the tasks window, served as nusic-media://art/<hash>/<size>.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { id3v24, type Id3Tags } from '../../scripts/lib/id3';
import type { RequestOutput } from '../../src/shared/ipc/contract';
import { fixtureDir, launch, uiWindow, windowByUrl } from './launch';

const hostile = join(import.meta.dirname, '../fixtures/generated/hostile');

/** The MPEG frames of a generated fixture, without its tags (so it carries no cover). */
function mpegBody(): Buffer {
  const b = readFileSync(join(fixtureDir, 'sine-vbr-noxing.mp3'));
  const start =
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0;
  return b.subarray(start);
}

function album(root: string, name: string, extra: Partial<Id3Tags> = {}): string {
  const dir = join(root, name);
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    join(dir, '01.mp3'),
    Buffer.concat([
      id3v24({ title: `${name} song`, artist: 'Ann', album: name, ...extra }),
      mpegBody(),
    ]),
  );
  return dir;
}

/** Counts every nativeImage decode in main from now on. */
async function spyOnNativeImage(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ nativeImage }) => {
    const g = globalThis as unknown as { nativeImageCalls: number };
    g.nativeImageCalls = 0;
    const target = nativeImage as unknown as Record<string, unknown>;
    for (const name of Object.keys(target)) {
      const fn = target[name];
      if (typeof fn !== 'function' || !name.startsWith('create')) continue;
      target[name] = (...args: unknown[]): unknown => {
        g.nativeImageCalls++;
        return (fn as (...a: unknown[]) => unknown).apply(nativeImage, args);
      };
    }
  });
}

async function addFolder(app: ElectronApplication, ui: Page, dir: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] });
  }, dir);
  const r = await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  expect(r.ok).toBe(true);
}

async function coverCounts(ui: Page): Promise<{ ready: number; pending: number; failed: number }> {
  const r = await ui.evaluate(() => window.nusic.diagnostics.get({}));
  if (!r.ok) throw new Error(r.error.code);
  return r.value.library.covers;
}

async function albums(ui: Page): Promise<RequestOutput<'library.recentAlbums'>['albums']> {
  const r = await ui.evaluate(() => window.nusic.library.recentAlbums({ limit: 50 }));
  if (!r.ok) throw new Error(r.error.code);
  return r.value.albums;
}

test('good covers get thumbnails; oversized and corrupt ones get the placeholder', async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-covers-')), 'Music');
  album(root, 'Embedded', {
    cover: { mime: 'image/png', data: readFileSync(join(fixtureDir, 'cover.png')) },
  });
  copyFileSync(join(fixtureDir, 'cover.jpg'), join(album(root, 'Folder'), 'folder.jpg'));
  copyFileSync(join(hostile, 'oversized-cover.png'), join(album(root, 'Oversized'), 'cover.png'));
  copyFileSync(join(hostile, 'corrupt-cover.jpg'), join(album(root, 'Corrupt'), 'cover.jpg'));
  copyFileSync(join(hostile, 'truncated-cover.png'), join(album(root, 'Truncated'), 'cover.png'));
  // Over 20 MB: never stored, never sent anywhere.
  const huge = Buffer.alloc(21 * 1024 * 1024);
  readFileSync(join(fixtureDir, 'cover.png')).copy(huge);
  writeFileSync(join(album(root, 'Huge'), 'front.png'), huge);

  const app = await launch();
  try {
    const ui = await uiWindow(app);
    await spyOnNativeImage(app);
    await addFolder(app, ui, root);

    // Two thumbnails made, three covers refused by the tasks window, the huge one never stored.
    await expect
      .poll(() => coverCounts(ui), { timeout: 30_000 })
      .toEqual({ ready: 2, pending: 0, failed: 3 });
    const byTitle = new Map((await albums(ui)).map((a) => [a.title, a.art]));
    expect(byTitle.size).toBe(6);
    for (const t of ['Oversized', 'Corrupt', 'Truncated', 'Huge'])
      expect(byTitle.get(t)).toBeNull();
    const embedded = byTitle.get('Embedded');
    const folder = byTitle.get('Folder');
    expect(embedded).toMatch(/^[0-9a-f]{64}$/);
    expect(folder).toMatch(/^[0-9a-f]{64}$/);

    // Thumbnails keep the aspect ratio and never upscale (the JPEG is 800×600).
    const sizes = await ui.evaluate(async (hash) => {
      const dims = async (size: number): Promise<[number, number]> => {
        const img = new Image();
        img.src = `nusic-media://art/${hash}/${String(size)}`;
        await img.decode();
        return [img.naturalWidth, img.naturalHeight];
      };
      return [await dims(64), await dims(256), await dims(1024)];
    }, folder ?? '');
    expect(sizes).toEqual([
      [64, 48],
      [256, 192],
      [800, 600],
    ]);

    // The library view shows art for the two good albums and the placeholder for the rest.
    await ui.evaluate(() => {
      window.location.hash = '#/songs';
    });
    const tiles = ui.locator('[data-ui="album-tile"]');
    await expect(tiles).toHaveCount(6);
    await expect(
      ui.locator('[data-ui="album-tile"] [data-ui="art"][data-state="ready"]'),
    ).toHaveCount(2);
    await expect(
      ui.locator('[data-ui="album-tile"] [data-ui="art"][data-state="placeholder"]'),
    ).toHaveCount(4);
    await expect
      .poll(() =>
        ui.evaluate(() =>
          [...document.querySelectorAll<HTMLImageElement>('img[data-ui="art"]')].every(
            (i) => i.complete && i.naturalWidth > 0,
          ),
        ),
      )
      .toBe(true);
    await ui.screenshot({ path: join(import.meta.dirname, '../../.artifacts/e2e/covers.png') });

    // Main never decoded an image; the tasks window did.
    expect(
      await app.evaluate(
        () => (globalThis as unknown as { nativeImageCalls: number }).nativeImageCalls,
      ),
    ).toBe(0);
    expect(
      await app.evaluate(({ webContents }) =>
        webContents.getAllWebContents().some((w) => w.getURL().includes('/tasks/')),
      ),
    ).toBe(true);

    // Unknown hashes, bad sizes and path tricks are not served.
    const status = (url: string): Promise<number> =>
      ui.evaluate(
        (u) =>
          new Promise<number>((resolve) => {
            const img = new Image();
            img.onload = () => {
              resolve(200);
            };
            img.onerror = () => {
              resolve(404);
            };
            img.src = u;
          }),
        url,
      );
    expect(await status(`nusic-media://art/${embedded ?? ''}/256`)).toBe(200);
    expect(await status(`nusic-media://art/${embedded ?? ''}/512`)).toBe(404);
    expect(await status(`nusic-media://art/${'0'.repeat(64)}/256`)).toBe(404);
    expect(await status(`nusic-media://art/..%2F..%2Flibrary.sqlite/256`)).toBe(404);
  } finally {
    await app.close();
  }
});

test('a tasks window that dies mid-decode is recreated and that cover is marked failed', async () => {
  const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-covers-crash-')), 'Music');
  copyFileSync(join(fixtureDir, 'cover.jpg'), join(album(root, 'One'), 'cover.jpg'));
  copyFileSync(join(fixtureDir, 'cover.png'), join(album(root, 'Two'), 'cover.png'));

  const app = await launch({ env: { NUSIC_E2E_TASKS: '1' } });
  try {
    const ui = await uiWindow(app);
    // Make the first decode hang, as a decompression bomb would, then kill the renderer.
    const tasks = await windowByUrl(app, '/tasks/');
    await tasks.evaluate(() => {
      const w = window as unknown as { hung: boolean; createImageBitmap: unknown };
      w.hung = false;
      w.createImageBitmap = () => {
        w.hung = true;
        return new Promise(() => undefined);
      };
    });
    await addFolder(app, ui, root);
    await expect
      .poll(() => tasks.evaluate(() => (window as unknown as { hung: boolean }).hung))
      .toBe(true);
    await app.evaluate(({ webContents }) => {
      const wc = webContents.getAllWebContents().find((w) => w.getURL().includes('/tasks/'));
      if (wc) process.kill(wc.getOSProcessId(), 'SIGKILL');
    });

    // The cover in flight fails for good; the next one gets a fresh tasks window.
    await expect
      .poll(() => coverCounts(ui), { timeout: 30_000 })
      .toEqual({ ready: 1, pending: 0, failed: 1 });
    expect((await albums(ui)).filter((a) => a.art !== null)).toHaveLength(1);
    // A rescan does not try the failed cover again.
    await ui.evaluate(() =>
      window.nusic.commands.dispatch({ id: 'library.rescan', args: {}, origin: 'menu' }),
    );
    await new Promise((r) => setTimeout(r, 1000));
    expect(await coverCounts(ui)).toEqual({ ready: 1, pending: 0, failed: 1 });
  } finally {
    await app.close();
  }
});
