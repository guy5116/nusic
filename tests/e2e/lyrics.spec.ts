// Milestone 4.7 (phase-4 §4.7): lyrics from .lrc files beside the songs in the lyrics panel,
// synced and not, found by `lyrics:` and in Search's Lyrics group, and made in the tap-to-sync
// editor. LRCLIB stays off, so nothing is asked online. The words are public-domain hymns.
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const audio = join(import.meta.dirname, '../fixtures/generated/audio');
const GIFTS = "'Tis the gift to be simple\n'Tis the gift to be free\n\nTis the gift to come down\n";

let app: ElectronApplication;
let ui: Page;
let music: string;

test.beforeAll(async () => {
  music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-lyrics-')), 'Music');
  mkdirSync(join(music, 'Hymns'), { recursive: true });
  copyFileSync(join(audio, 'seek.ogg'), join(music, 'Hymns/Grace.ogg'));
  writeFileSync(
    join(music, 'Hymns/Grace.lrc'),
    '[ar:John Newton]\n[00:00.00]Amazing grace how sweet the sound\n' +
      '[00:20.00]That saved a wretch like me\n[00:40.00]I once was lost but now am found\n',
  );
  copyFileSync(join(audio, 'seek.opus'), join(music, 'Hymns/Gifts.opus'));
  writeFileSync(join(music, 'Hymns/Gifts.lrc'), GIFTS);
  copyFileSync(join(audio, 'sine.flac'), join(music, 'Hymns/Bare.flac'));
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
    .toBe(3);
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** The one song a search finds. */
async function find(query: string): Promise<number> {
  const r = await ui.evaluate((q) => window.nusic.library.search({ query: q }), query);
  const id = r.ok ? r.value.tracks[0] : undefined;
  if (id === undefined) throw new Error(`nothing found for ${query}`);
  return id;
}

/** Loads the song, paused. */
async function load(trackId: number): Promise<void> {
  await dispatch('playback.playTrack', { trackId });
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
      return r.ok ? r.value.current : null;
    })
    .toBe(trackId);
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
}

const panel = (): ReturnType<Page['locator']> => ui.locator('[data-ui="lyrics"]');
/** Opens the lyrics panel unless an earlier test left it open. */
async function showPanel(): Promise<void> {
  if (!(await panel().isVisible())) await dispatch('view.toggleLyrics');
  await expect(panel()).toBeVisible();
}

test('synced lyrics follow the song, and a line plays from its start', async () => {
  await load(await find('lyrics:amazing'));
  await ui.locator('[data-ui="now-playing-lyrics"]').click();
  await expect(ui.locator('[data-ui="right-panel"]')).toHaveAttribute('data-state', 'lyrics');
  await expect(panel()).toHaveAttribute('data-state', 'synced');
  await expect(panel().locator('[data-ui="lyrics-source"]')).toHaveText('From an .lrc file');
  const lines = panel().locator('[data-ui="lyrics-line"]');
  await expect(lines).toHaveCount(3);
  await lines.nth(2).getByRole('button').click();
  await expect(lines.nth(2)).toHaveAttribute('data-state', 'active');
  await expect(lines.nth(0)).toHaveAttribute('data-state', 'past');
  await expect(ui.locator('[data-ui="now-playing-elapsed"]')).toContainText('0:40'); // Ogg: ≈
});

test('plain lyrics show as text, and songs without lyrics offer LRCLIB', async () => {
  await load(await find('lyrics:simple'));
  await showPanel();
  await expect(panel()).toHaveAttribute('data-state', 'plain');
  await expect(panel().locator('[data-ui="lyrics-source"]')).toHaveText(
    'From an .lrc file · Not synced',
  );
  await expect(panel().locator('[data-ui="lyrics-text"]')).toContainText('come down');

  // The song without lyrics: the one neither lyrics search finds.
  const all = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  const withWords = [await find('lyrics:amazing'), await find('lyrics:simple')];
  const bare = (all.ok ? all.value.ids : []).find((id) => !withWords.includes(id));
  if (bare === undefined) throw new Error('no song without lyrics');
  await load(bare);
  await expect(panel()).toHaveAttribute('data-state', 'none');
  await expect(panel()).toContainText('No lyrics for this song.');
  await expect(panel().locator('[data-ui="lyrics-online"]')).toContainText('lrclib.net');
});

test('search finds songs by their words', async () => {
  await dispatch('nav.search', { query: 'wretch' });
  const hit = ui.locator('[data-ui="lyrics-hit"]');
  await expect(hit).toHaveCount(1);
  await expect(hit).toContainText('That saved a wretch like me');
  await dispatch('nav.search', { query: 'lyrics:gift' });
  await expect(ui.getByRole('grid', { name: 'Songs' }).getByRole('row')).toHaveCount(2);
  await expect(hit).toContainText('gift to be simple');
});

test('the tap-to-sync editor makes synced lyrics, leaving the watched folder’s .lrc alone', async () => {
  await load(await find('lyrics:simple'));
  await showPanel();
  await dispatch('lyrics.edit');
  const editor = ui.locator('[data-ui="lyrics-editor"]');
  await expect(editor.getByRole('textbox')).toHaveValue(GIFTS.trimEnd());
  await editor.getByRole('button', { name: 'Start tapping' }).click();
  const tap = editor.locator('[data-ui="lyrics-tap"]');
  await expect(tap).toBeFocused();
  for (let i = 1; i <= 3; i++) {
    await ui.keyboard.press('Space');
    await expect(editor.getByRole('status')).toHaveText(`${String(i)} of 3 lines`);
  }
  await editor.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(editor).toBeHidden();
  await expect(panel()).toHaveAttribute('data-state', 'synced');
  await expect(panel().locator('[data-ui="lyrics-source"]')).toHaveText('Synced by you');
  await expect(panel().locator('[data-ui="lyrics-line"]')).toHaveCount(3);
  expect(readFileSync(join(music, 'Hymns/Gifts.lrc'), 'utf8')).toBe(GIFTS);
});
