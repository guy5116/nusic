// Milestone 5.6 (phase-5-desktop-integration.md): the integrations' settings, Discord shown as
// unavailable without an application ID (ADR-360), and the now-playing file end to end (ADR-364).
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { id3v24 } from '../../scripts/lib/id3';
import {
  NOW_PLAYING_COVER,
  NOW_PLAYING_JSON,
  NowPlayingFileSchema,
} from '../../src/shared/integrations';
import { fixtureDir, launch, uiWindow } from './launch';

/** The 180 s CBR seek fixture without its tags, so the copy gets its own. */
function mpegBody(): Buffer {
  const b = readFileSync(join(fixtureDir, 'seek-cbr.mp3'));
  const start =
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0;
  return b.subarray(start);
}

const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-int-lib-')), 'Night Drive');
let app: ElectronApplication;
let ui: Page;

test.describe.configure({ mode: 'serial' });

/** The next folder dialog answers with this folder. */
async function dialogAnswers(folder: string): Promise<void> {
  await app.evaluate(({ dialog }, f) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
  }, folder);
}

async function setting(id: string): Promise<unknown> {
  const r = await ui.evaluate(() => window.nusic.settings.getAll({}));
  return r.ok ? r.value[id] : undefined;
}

// The switch's input is visually hidden; its label takes the click.
const switchLabelled = (text: string): Locator => ui.locator('label').filter({ hasText: text });

test.beforeAll(async () => {
  mkdirSync(root, { recursive: true });
  const cover = { mime: 'image/png', data: readFileSync(join(fixtureDir, 'cover.png')) };
  const tags = id3v24({ title: 'First Light', artist: 'Ann', album: 'Night Drive', cover });
  writeFileSync(join(root, '01 secret-file-name.mp3'), Buffer.concat([tags, mpegBody()]));
  app = await launch();
  ui = await uiWindow(app);
  await dialogAnswers(root);
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'watched' },
      origin: 'menu',
    }),
  );
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.trackSummaries({ ids: [1] }));
        return r.ok ? (r.value.tracks[0]?.art ?? null) : null;
      },
      { timeout: 30_000 },
    )
    .not.toBeNull();
});

test.afterAll(async () => {
  await app.close();
});

test('the integrations settings: each off, Discord unavailable with its reason', async () => {
  await ui.evaluate(() => {
    window.location.hash = '#/settings/integrations/discord';
  });
  const discord = ui.locator('[data-setting="integrations.discord"]');
  await expect(discord).toHaveAttribute('data-state', 'target');
  await expect(discord.locator('input[role="switch"]')).toBeDisabled();
  await expect(discord.locator('[data-ui="setting-unavailable"]')).toContainText(
    'Discord application ID',
  );
  await expect(discord).toBeInViewport();
  // The jump scrolls the content sheet, never the window itself.
  expect(await ui.evaluate(() => document.scrollingElement?.scrollTop)).toBe(0);
  for (const id of ['notifications', 'nowPlayingFile']) {
    const row = ui.locator(`[data-setting="integrations.${id}"]`);
    await expect(row.locator('input[role="switch"]')).toBeEnabled();
    await expect(row.locator('input[role="switch"]')).not.toBeChecked();
  }
  // The folder is main's alone.
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(all.ok && Object.keys(all.value)).not.toContain('integrations.nowPlayingFolder');
});

test('the now-playing file follows the song in the folder chosen, never in the library', async () => {
  const fileSwitch = switchLabelled('Write a now-playing file');
  // A folder inside the library is refused, and the switch goes back off.
  await dialogAnswers(root);
  await fileSwitch.click();
  // The refusal, not the setting: it is off from the start, so a poll for off passes before
  // main has even asked for the folder, and the next click would race that dialog.
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Choose a folder outside your library folders',
  );
  await expect.poll(() => setting('integrations.nowPlayingFile')).toBe(false);
  expect(readdirSync(root)).not.toContain(NOW_PLAYING_JSON);

  const out = mkdtempSync(join(tmpdir(), 'nusic-e2e-int-out-'));
  await dialogAnswers(out);
  await fileSwitch.click();
  await expect.poll(() => setting('integrations.nowPlayingFile')).toBe(true);
  await expect(fileSwitch.locator('input')).toBeChecked();

  const read = () => {
    try {
      return NowPlayingFileSchema.parse(
        JSON.parse(readFileSync(join(out, NOW_PLAYING_JSON), 'utf8')),
      );
    } catch {
      return null;
    }
  };
  await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'queue.playContext',
      args: { source: { kind: 'album', name: 'Night Drive' }, trackIds: [1], index: 0 },
      origin: 'menu',
    }),
  );
  await expect.poll(read, { timeout: 20_000 }).toMatchObject({
    state: 'playing',
    title: 'First Light',
    artist: 'Ann',
    album: 'Night Drive',
    cover: true,
  });
  const text = readFileSync(join(out, NOW_PLAYING_JSON), 'utf8');
  expect(text).not.toContain('secret-file-name');
  expect(text).not.toContain(root);
  expect([...readFileSync(join(out, NOW_PLAYING_COVER)).subarray(0, 3)]).toEqual([
    0xff, 0xd8, 0xff,
  ]);
  expect(readdirSync(out).sort()).toEqual([NOW_PLAYING_COVER, NOW_PLAYING_JSON]);

  await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'playback.pause', args: {}, origin: 'menu' }),
  );
  await expect.poll(() => read()?.state, { timeout: 20_000 }).toBe('paused');

  // Turned off: one last "stopped".
  await fileSwitch.click();
  await expect.poll(() => read()?.state, { timeout: 20_000 }).toBe('stopped');
});
