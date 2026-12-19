// Milestone 7.1 (phase-7 §7.1): Stage view. F11, the palette and a double-click on the art open it;
// Escape and F11 leave. It shows the playing song's cover (blurred behind, drifting unless motion
// is reduced), its synced lyrics line by line and word by word (enhanced LRC), and what is up
// next; its controls hide when idle. The words are a public-domain hymn.
import { copyFileSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const audio = join(import.meta.dirname, '../fixtures/generated/audio');

let app: ElectronApplication;
let ui: Page;
/** The song with a cover and lyrics, the one with neither, and one with another cover. */
let grace: number;
let bare: number;
let psalm: number;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-stage-')), 'Music');
  // A song with a folder cover and enhanced LRC; one with neither.
  mkdirSync(join(music, 'Hymns'), { recursive: true });
  copyFileSync(join(audio, 'seek.flac'), join(music, 'Hymns/Grace.flac'));
  copyFileSync(join(audio, 'cover.png'), join(music, 'Hymns/cover.png'));
  writeFileSync(
    join(music, 'Hymns/Grace.lrc'),
    '[00:00.00]<00:00.00>Amazing <00:00.50>grace\n' +
      '[00:20.00]<00:20.00>How <00:20.50>sweet <00:21.00>the <00:21.50>sound\n' +
      '[00:40.00]That saved a wretch like me\n',
  );
  mkdirSync(join(music, 'Bare'));
  copyFileSync(join(audio, 'sine.wav'), join(music, 'Bare/Bare.wav'));
  mkdirSync(join(music, 'Psalms'));
  copyFileSync(join(audio, 'gapless-1.flac'), join(music, 'Psalms/Psalm.flac'));
  copyFileSync(join(audio, 'cover.jpg'), join(music, 'Psalms/cover.jpg'));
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
        return r.ok && r.value.tracks === 3 && r.value.roots.every((x) => x.scan === null);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  grace = await find('lyrics:amazing');
  const all = await ui.evaluate(() =>
    window.nusic.library.list({ source: { kind: 'all', sort: { by: 'title', desc: false } } }),
  );
  const others = (all.ok ? all.value.ids : []).filter((id) => id !== grace);
  // The song whose cover has come through the pipeline, and the one with none.
  const summaries = async () => {
    const r = await ui.evaluate((ids) => window.nusic.library.trackSummaries({ ids }), others);
    return r.ok ? r.value.tracks : [];
  };
  await expect.poll(async () => (await summaries()).some((x) => x.art !== null)).toBe(true);
  const tracks = await summaries();
  const withArt = tracks.find((x) => x.art !== null)?.id;
  const without = tracks.find((x) => x.art === null)?.id;
  if (withArt === undefined || without === undefined) throw new Error('no second or third song');
  bare = without;
  psalm = withArt;
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

const stage = (): Locator => ui.locator('[data-ui="stage"]');

/** The one song a search finds. */
async function find(query: string): Promise<number> {
  const r = await ui.evaluate((q) => window.nusic.library.search({ query: q }), query);
  const id = r.ok ? r.value.tracks[0] : undefined;
  if (id === undefined) throw new Error(`nothing found for ${query}`);
  return id;
}

/** Loads the song, paused at `at` seconds. */
async function load(trackId: number, at = 0): Promise<void> {
  await dispatch('playback.playTrack', { trackId });
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
      return r.ok ? r.value.current : null;
    })
    .toBe(trackId);
  await dispatch('playback.pause');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
  await dispatch('player.seek', { to: at });
}

async function focusPage(): Promise<void> {
  await ui.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
}

/** A song's title as the library shows it. */
async function titleOf(id: number): Promise<string> {
  const r = await ui.evaluate((x) => window.nusic.library.trackSummaries({ ids: [x] }), id);
  const title = r.ok ? r.value.tracks[0]?.title : undefined;
  if (!title) throw new Error(`no title for ${String(id)}`);
  return title;
}

test('F11 opens Stage over the app with the song and its cover; Escape and F11 leave', async () => {
  await load(grace);
  await dispatch('queue.add', { trackIds: [bare] });
  await focusPage();
  await ui.keyboard.press('F11');
  await expect(stage()).toBeVisible();
  await expect(stage()).toHaveAttribute('aria-label', 'Stage view');
  await expect(stage().locator('[data-ui="stage-art"] img')).toBeVisible();
  await expect(stage().locator('[data-ui="stage-backdrop"]')).toHaveAttribute('data-state', 'art');
  await expect(stage().locator('[data-ui="stage-info"]')).toContainText(await titleOf(grace));
  const upNext = stage().locator('[data-ui="stage-up-next"]');
  await expect(upNext).toContainText('Up next');
  await expect(upNext).toContainText(await titleOf(bare));
  // The rest of the app is out of reach, and focus is in Stage.
  expect(
    await ui.evaluate(() => document.querySelector('[data-ui="sidebar"]')?.closest('[inert]')),
  ).not.toBeNull();
  await expect(stage()).toBeFocused();
  await ui
    .locator('[data-ui="sidebar-item"]')
    .first()
    .evaluate((el) => {
      (el as HTMLElement).focus();
    });
  await expect(stage()).toBeFocused();
  // The bar's keys still work: Space plays.
  await ui.keyboard.press('Space');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'playing');
  await ui.keyboard.press('Space');
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');

  await ui.keyboard.press('Escape');
  await expect(stage()).toHaveCount(0);
  expect(await ui.evaluate(() => document.querySelector('[inert]'))).toBeNull();
  // Focus goes back where it was.
  const item = ui.locator('[data-ui="sidebar-item"]').first();
  await item.focus();
  await ui.keyboard.press('F11');
  await expect(stage()).toBeFocused();
  await ui.keyboard.press('F11');
  await expect(stage()).toHaveCount(0);
  await expect(item).toBeFocused();
  // A held F11 opens Stage once; its repeats don't flash it on and off.
  await ui.keyboard.down('F11');
  await ui.keyboard.down('F11'); // a repeat: it would close Stage again
  await ui.keyboard.up('F11');
  await expect(stage()).toBeVisible();
  await ui.waitForTimeout(300);
  await expect(stage()).toBeVisible();
  await ui.keyboard.press('F11');
  await expect(stage()).toHaveCount(0);
});

test('synced lyrics follow the song line by line and word by word', async () => {
  await load(grace, 20.6);
  await dispatch('view.toggleStage');
  const lyrics = stage().locator('[data-ui="stage-lyrics"]');
  await expect(lyrics).toHaveAttribute('data-state', 'synced');
  await expect(stage()).toHaveAttribute('data-lyrics', 'synced');
  const lines = lyrics.locator('[data-ui="stage-lyrics-line"]');
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(1)).toHaveAttribute('data-state', 'active');
  await expect(lines.nth(0)).toHaveAttribute('data-state', 'past');
  await expect(lines.nth(2)).toHaveAttribute('data-state', 'next');
  const words = lines.nth(1).locator('[data-ui="stage-lyrics-word"]');
  await expect(words).toHaveText(['How ', 'sweet ', 'the ', 'sound']);
  await expect(lines.nth(1).locator('[data-state="sung"]')).toHaveCount(2);
  await expect(lines.nth(1).locator('[data-state="waiting"]')).toHaveCount(2);
  // The playing line sits in view: the list moved up to it.
  await expect
    .poll(() => lyrics.locator('ol').evaluate((el) => getComputedStyle(el).transform))
    .not.toBe('none');

  await dispatch('player.seek', { to: 21.6 });
  await expect(lines.nth(1).locator('[data-state="sung"]')).toHaveCount(4);
  await dispatch('player.seek', { to: 40.5 });
  await expect(lines.nth(2)).toHaveAttribute('data-state', 'active');
  await expect(lines.nth(1).locator('[data-state="sung"]')).toHaveCount(4); // a past line is sung

  // Playing moves on by itself: word by word, before the next deck report.
  await dispatch('player.seek', { to: 0.2 });
  await expect(lines.nth(0)).toHaveAttribute('data-state', 'active');
  await expect(lines.nth(0).locator('[data-state="sung"]')).toHaveCount(1);
  await dispatch('playback.play');
  await expect(lines.nth(0).locator('[data-state="sung"]')).toHaveCount(2);
  await dispatch('playback.pause');

  // A click on a line plays from it.
  await lines.nth(2).getByRole('button').click();
  await expect(lines.nth(2)).toHaveAttribute('data-state', 'active');
  await expect(stage().locator('[data-ui="now-playing-elapsed"]')).toHaveText('0:40');
  // From the keyboard: the playing line is the tab stop, arrows move, Enter plays from a line.
  const button = (i: number) => lines.nth(i).getByRole('button');
  await expect(button(2)).toHaveAttribute('tabindex', '0');
  await expect(button(1)).toHaveAttribute('tabindex', '-1');
  await button(2).focus();
  await ui.keyboard.press('ArrowUp');
  await expect(button(1)).toBeFocused();
  await ui.keyboard.press('Enter');
  await expect(lines.nth(1)).toHaveAttribute('data-state', 'active');
  await dispatch('view.closeStage');
  await expect(stage()).toHaveCount(0);
});

test('the palette and a double-click on the art open and leave Stage', async () => {
  await focusPage();
  await ui.keyboard.press('Control+k');
  const input = ui.locator('[data-ui="palette-input"]');
  await expect(input).toBeFocused();
  await ui.keyboard.type('stage view');
  const active = ui.locator('[data-ui="palette-option"][aria-selected="true"]');
  await expect(active).toContainText('Stage view');
  await expect(active).toContainText('F11');
  await ui.keyboard.press('Enter');
  await expect(stage()).toBeVisible();
  // In Stage, the palette offers the way out, with its key.
  await ui.keyboard.press('Control+k');
  await expect(input).toBeFocused();
  await ui.keyboard.type('leave stage');
  await expect(active).toContainText('Leave Stage view');
  await expect(active).toContainText('Esc');
  await ui.keyboard.press('Enter');
  await expect(stage()).toHaveCount(0);

  await ui.locator('[data-ui="now-playing-art"]').dblclick();
  await expect(stage()).toBeVisible();
  await stage().locator('[data-ui="stage-art"]').dblclick();
  await expect(stage()).toHaveCount(0);
  // And the close button.
  await dispatch('view.toggleStage');
  await stage().locator('[data-ui="stage-close"]').click();
  await expect(stage()).toHaveCount(0);
});

test('idle hides the controls and the pointer; input brings them back', async () => {
  await ui.evaluate(() => window.nusic.settings.set({ id: 'stage.idleSeconds', value: 1 }));
  await dispatch('view.toggleStage');
  await ui.mouse.move(400, 300);
  const controls = stage().locator('[data-ui="stage-controls"]');
  await expect(stage()).toHaveAttribute('data-state', 'idle', { timeout: 5000 });
  await expect.poll(() => controls.evaluate((el) => getComputedStyle(el).opacity)).toBe('0');
  expect(await stage().evaluate((el) => getComputedStyle(el).cursor)).toBe('none');
  await ui.mouse.move(420, 320);
  await expect(stage()).toHaveAttribute('data-state', 'active');
  await expect.poll(() => controls.evaluate((el) => getComputedStyle(el).opacity)).toBe('1');
  // 0 keeps them.
  await ui.evaluate(() => window.nusic.settings.set({ id: 'stage.idleSeconds', value: 0 }));
  await ui.waitForTimeout(1500);
  await expect(stage()).toHaveAttribute('data-state', 'active');
  await ui.evaluate(() => window.nusic.settings.set({ id: 'stage.idleSeconds', value: 3 }));
  await dispatch('view.closeStage');
});

test('the background drifts unless motion is reduced, and glows without a cover', async () => {
  await load(grace);
  await dispatch('view.toggleStage');
  const layer = stage().locator('[data-ui="stage-backdrop"] img').last();
  const animations = () => layer.evaluate((el) => getComputedStyle(el).animationName);
  await expect.poll(animations).toMatch(/drift/);
  // One sweep takes at least the floor, even when a theme asks for a faster --dur-drift (ADR-550).
  const drift = () =>
    layer.evaluate((el) =>
      el
        .getAnimations()
        .filter((a) => a instanceof CSSAnimation && a.animationName.includes('drift'))
        .map((a) => Number(a.effect?.getComputedTiming().duration)),
    );
  for (const value of [null, '1ms']) {
    await ui.evaluate((v) => {
      if (v) document.documentElement.style.setProperty('--dur-drift', v);
      else document.documentElement.style.removeProperty('--dur-drift');
    }, value);
    const ms = await drift();
    expect(ms, `--dur-drift ${String(value)}`).toHaveLength(1);
    expect(ms[0], `--dur-drift ${String(value)}`).toBeGreaterThanOrEqual(20_000);
  }
  await ui.evaluate(() => document.documentElement.style.removeProperty('--dur-drift'));
  await ui.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(animations).not.toMatch(/drift/);
  await ui.emulateMedia({ reducedMotion: 'no-preference' });
  await expect.poll(animations).toMatch(/drift/);
  // Its own switch stills it too (ADR-561): no animation runs on the layer at all.
  const still = (v: boolean) =>
    ui.evaluate((on) => window.nusic.settings.set({ id: 'stage.drift', value: on }), v);
  await still(false);
  await expect(stage().locator('[data-ui="stage-backdrop"]')).toHaveAttribute('data-drift', 'off');
  await expect.poll(animations).not.toMatch(/drift/);
  await expect.poll(() => layer.evaluate((el) => el.getAnimations().length)).toBe(0);
  await still(true);
  await expect.poll(animations).toMatch(/drift/);

  // The song without a cover or lyrics: a plain glow, the cover's placeholder, no lyrics.
  await load(bare);
  await expect(stage().locator('[data-ui="stage-backdrop"]')).toHaveAttribute(
    'data-state',
    'plain',
  );
  await expect(stage().locator('[data-ui="stage-backdrop"] img')).toHaveCount(0);
  await expect(stage().locator('[data-ui="stage-art"] [data-state="placeholder"]')).toBeVisible();
  await expect(stage()).toHaveAttribute('data-lyrics', 'none');
  await dispatch('view.closeStage');
});

test('skipping fast never cuts the background, and Stage announces each song', async () => {
  await load(bare);
  await dispatch('view.toggleStage');
  const backdrop = stage().locator('[data-ui="stage-backdrop"]');
  await expect(backdrop.locator(':scope > *')).toHaveCount(1);
  // Every change to the layers: how many there are, when one is added, and how far the layer over
  // a removed one had faded in ('none': the removed one was on top).
  await backdrop.evaluate((el) => {
    const log = { most: 1, added: [] as number[], over: [] as string[] };
    (window as unknown as { stageLog: typeof log }).stageLog = log;
    new MutationObserver((records) => {
      log.most = Math.max(log.most, el.children.length);
      for (const r of records) {
        if (r.addedNodes.length) log.added.push(performance.now());
        if (r.removedNodes.length)
          log.over.push(
            r.nextSibling instanceof Element ? getComputedStyle(r.nextSibling).opacity : 'none',
          );
      }
    }).observe(el, { childList: true });
  });
  // Repeat one: the short song without a cover stays, rather than the next coming after it.
  await dispatch('player.repeat', { mode: 'one' });
  for (let i = 0; i < 8; i++) {
    await dispatch('playback.playTrack', { trackId: i % 2 ? bare : grace });
    await ui.waitForTimeout(80);
  }
  await expect(backdrop).toHaveAttribute('data-state', 'plain');
  await expect(backdrop.locator(':scope > *')).toHaveCount(1);
  const log = await ui.evaluate(
    () =>
      (window as unknown as { stageLog: { most: number; added: number[]; over: string[] } })
        .stageLog,
  );
  expect(log.most).toBeLessThanOrEqual(2);
  expect(log.over.length).toBeGreaterThan(0);
  expect(log.over).toEqual(log.over.map(() => '1'));
  // At most one new layer every 600 ms: under 2 Hz (security.md §8).
  for (let i = 1; i < log.added.length; i++)
    expect((log.added[i] ?? 0) - (log.added[i - 1] ?? 0)).toBeGreaterThan(590);
  // The bar is inert under Stage, so Stage has the live region.
  await expect(stage().locator('[data-ui="stage-announcer"]')).toContainText(await titleOf(bare));
  await dispatch('playback.pause');
  await dispatch('player.repeat', { mode: 'off' });
  await dispatch('view.closeStage');
});

/**
 * Logs every change to what Stage shows, with its time: the art in front (a cover's URL, or
 * `placeholder`) or the kind of visualizer behind (`none` when there is none).
 */
function watch(what: 'art' | 'viz'): Promise<void> {
  return stage().evaluate((el, w) => {
    const read = (): string =>
      w === 'art'
        ? (el.querySelector('[data-ui="stage-art"] [data-ui="art"]')?.getAttribute('src') ??
          'placeholder')
        : (el
            .querySelector('[data-ui="stage-backdrop"] [data-ui="visualizer"]')
            ?.getAttribute('data-kind') ?? 'none');
    const log = { at: [performance.now()], shown: [read()] };
    Object.assign(window, { [`${w}Log`]: log });
    new MutationObserver(() => {
      const now = read();
      if (now === log.shown.at(-1)) return;
      log.at.push(performance.now());
      log.shown.push(now);
    }).observe(el, { subtree: true, childList: true, attributes: true });
  }, what);
}

const watched = (what: 'art' | 'viz'): Promise<{ at: number[]; shown: string[] }> =>
  ui.evaluate(
    (w) => (window as unknown as Record<string, { at: number[]; shown: string[] }>)[`${w}Log`],
    what,
  ) as Promise<{ at: number[]; shown: string[] }>;

/** Changes after the first come at least `ms` apart. */
function spaced({ at }: { at: number[] }, ms: number): void {
  for (let i = 2; i < at.length; i++)
    expect((at[i] ?? 0) - (at[i - 1] ?? 0), `change ${String(i)}`).toBeGreaterThan(ms - 10);
}

test('fast skips and V change the art and the visualizer at most every 600 ms', async () => {
  // security.md §8, ADR-552: a held Ctrl+Right, media keys or the remote can skip at the key-repeat
  // rate, and V cycles the visualizer behind everything (Milkdrop's canvas is opaque).
  await load(grace);
  await dispatch('view.toggleStage');
  await expect(stage().locator('[data-ui="stage-art"] img')).toBeVisible();
  await watch('art');
  await dispatch('player.repeat', { mode: 'one' });
  for (let i = 0; i < 40; i++) {
    await dispatch('playback.playTrack', { trackId: i % 2 ? grace : psalm });
    await ui.waitForTimeout(40);
  }
  // It ends on the last song's cover, having gone cover to cover, never through the placeholder.
  const img = stage().locator('[data-ui="stage-art"] img');
  await expect(img).toHaveAttribute('src', /\/art\//);
  await expect
    .poll(async () => (await watched('art')).shown.at(-1))
    .toBe(await img.getAttribute('src'));
  const art = await watched('art');
  expect(art.shown.length, art.shown.join(' ')).toBeGreaterThan(2);
  expect(
    art.shown.every((src) => src.startsWith('nusic-media:')),
    art.shown.join(' '),
  ).toBe(true);
  spaced(art, 600);

  // Six presses of V, faster than the hold: from bars to particles, short of Milkdrop (whose
  // stand-in where WebGL2 is missing would be a change of its own).
  await ui.evaluate(() => window.nusic.settings.set({ id: 'visualizer.stage', value: 'bars' }));
  const viz = stage().locator('[data-ui="stage-backdrop"] [data-ui="visualizer"]');
  await expect(viz).toHaveAttribute('data-kind', 'bars');
  await watch('viz');
  await stage().focus();
  for (let i = 0; i < 6; i++) {
    await ui.keyboard.press('v');
    await ui.waitForTimeout(250);
  }
  await expect.poll(async () => (await watched('viz')).shown.at(-1)).toBe('particles');
  const kinds = await watched('viz');
  expect(kinds.shown.length, kinds.shown.join(' ')).toBeGreaterThan(2);
  spaced(kinds, 600);
  await ui.evaluate(() => window.nusic.settings.set({ id: 'visualizer.stage', value: 'none' }));
  await dispatch('playback.pause');
  await dispatch('player.repeat', { mode: 'off' });
  await dispatch('view.closeStage');
});
