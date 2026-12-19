// Milestone 7.5 (phase-7 §7.5): the motion pass. The album grid's cover morphs into the album page
// (a view transition), a queue move slides its rows, notices come in and go out in turn, and pages
// show a skeleton while they load. Under reduced motion none of them moves (ADR-507). The beat
// glow's tests are with the visualizers' (visualizers.spec.ts).
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

const repo = join(import.meta.dirname, '../..');
const TRACKS = 60;

let app: ElectronApplication;
let ui: Page;

test.describe.configure({ mode: 'serial' });

declare global {
  interface Window {
    /** What the page started: view transitions' pseudo-element animations, and WAAPI ids. */
    motionLog?: { transitions: string[][]; animations: Animation[]; css: string[] };
  }
}

test.beforeAll(async () => {
  const music = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-motion-')), 'Music');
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
        return r.ok && r.value.tracks === TRACKS && r.value.roots.every((x) => x.scan === null);
      },
      { timeout: 30_000 },
    )
    .toBe(true);
  // Record what starts moving, so a 220 ms motion is never missed by polling.
  await ui.evaluate(() => {
    const log = {
      transitions: [] as string[][],
      animations: [] as Animation[],
      css: [] as string[],
    };
    window.motionLog = log;
    const start = document.startViewTransition.bind(document);
    document.startViewTransition = ((update: ViewTransitionUpdateCallback) => {
      const vt = start(update);
      vt.ready.then(
        () => {
          log.transitions.push(
            document
              .getAnimations()
              .map((a) => (a.effect as KeyframeEffect | null)?.pseudoElement ?? '')
              .filter((p) => p !== ''),
          );
        },
        () => undefined,
      );
      return vt;
    }) as typeof document.startViewTransition;
    const { animate } = Element.prototype as { animate: Element['animate'] };
    Element.prototype.animate = function (this: Element, ...args: Parameters<Element['animate']>) {
      const a = animate.apply(this, args);
      log.animations.push(a);
      return a;
    };
    document.addEventListener('animationstart', (e) => {
      log.css.push(e.animationName);
    });
  });
});

test.afterAll(async () => {
  await app.close();
});

const dispatch = (id: string, args: unknown = {}): Promise<unknown> =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

async function set(id: string, value: unknown): Promise<void> {
  await ui.evaluate(([i, v]) => window.nusic.settings.set({ id: i, value: v }), [
    id,
    value,
  ] as const);
}

async function go(hash: string): Promise<void> {
  await ui.evaluate((h) => {
    window.location.hash = h;
  }, hash);
}

const clearLog = (): Promise<void> =>
  ui.evaluate(() => {
    const log = window.motionLog;
    if (!log) return;
    log.transitions.length = 0;
    log.animations.length = 0;
    log.css.length = 0;
  });
const transitions = (): Promise<string[][]> =>
  ui.evaluate(() => window.motionLog?.transitions ?? []);
const slides = (): Promise<number> =>
  ui.evaluate(() => window.motionLog?.animations.filter((a) => a.id === 'slide').length ?? 0);
const css = (): Promise<string[]> => ui.evaluate(() => window.motionLog?.css ?? []);

/** Opens the first album with art from the grid, as a click. */
async function openAlbum(): Promise<void> {
  await go('#/albums');
  const tile = ui.locator('[data-ui="album-tile"]:has(img[data-ui="art"])').first();
  await expect(tile).toBeVisible({ timeout: 15_000 });
  await tile.click();
  await expect(ui.locator('[data-ui="album-hero"] > [data-ui="art"]')).toBeVisible();
}

test('an album opened from the grid grows its cover into the page', async () => {
  await clearLog();
  await openAlbum();
  await expect.poll(transitions).toHaveLength(1);
  const [pseudos] = await transitions();
  expect(pseudos).toContain('::view-transition-group(morph)');
  // The cover is named only for the transition.
  await expect
    .poll(() =>
      ui.evaluate(
        () =>
          [...document.querySelectorAll<HTMLElement>('[data-ui="art"]')].filter(
            (el) => el.style.viewTransitionName !== '',
          ).length,
      ),
    )
    .toBe(0);
});

test('a queue move slides the rows it changed', async () => {
  const ids = await ui.evaluate(async () => {
    const r = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    return r.ok ? r.value.ids.slice(0, 5) : [];
  });
  await dispatch('queue.add', { trackIds: ids });
  if ((await ui.locator('[data-ui="right-panel"]').count()) === 0)
    await dispatch('view.toggleQueue');
  const rows = ui.locator('[data-ui="queue-section"][data-state="manual"] [role="row"]');
  await expect(rows.nth(2)).toBeVisible();
  await rows.first().click();
  await clearLog();
  await ui.keyboard.press('Alt+ArrowDown');
  // The moved row and the one it passed.
  await expect.poll(slides).toBe(2);
});

/** Shows a notice as main does. */
async function notice(messageKey: string): Promise<void> {
  await app.evaluate(({ BrowserWindow }, key) => {
    for (const w of BrowserWindow.getAllWindows())
      if (w.webContents.getURL().includes('/renderer/'))
        w.webContents.send('nusic:event', 'app.notice', { level: 'info', messageKey: key });
  }, messageKey);
}
test('notices rise in, and one that goes fades out before the rest close up', async () => {
  await clearLog();
  const shown = ui.locator('[data-ui="notices"] > div');
  await notice('notice.undo.nothing');
  await notice('notice.undo.invalid');
  await expect(shown).toHaveCount(2);
  await expect
    .poll(css)
    .toEqual([expect.stringContaining('notice-in'), expect.stringContaining('notice-in')]);
  // The newest goes: it plays its way out, then leaves, and the other slides into its place.
  // First both entrances finish: under load one can start late, after a fixed wait.
  await expect
    .poll(() =>
      shown.evaluateAll(
        (els) =>
          els
            .flatMap((e) => e.getAnimations({ subtree: true }))
            .filter((a) => a.playState !== 'finished').length,
      ),
    )
    .toBe(0);
  await clearLog();
  await shown.last().locator('button[aria-label]').click();
  await expect.poll(css).toEqual([expect.stringContaining('notice-out')]);
  await expect(shown).toHaveCount(1);
  await expect.poll(slides).toBe(1);
  await shown.first().locator('button[aria-label]').click();
  await expect(shown).toHaveCount(0);
});

test('a page shows a skeleton while it loads', async () => {
  await go('#/albums');
  await app.evaluate(({ ipcMain }) => {
    // Test-only: Electron keeps invoke handlers in this map (Electron 45).
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
      ._invokeHandlers;
    const real = handlers.get('library.album') as (...a: unknown[]) => Promise<unknown>;
    (globalThis as { realAlbum?: unknown }).realAlbum = real;
    handlers.set('library.album', async (...a: unknown[]) => {
      await new Promise((r) => setTimeout(r, 1500));
      return real(...a);
    });
  });
  const albums = await ui.evaluate(async () => {
    const r = await window.nusic.library.albums({});
    return r.ok ? r.value.albums.map((a) => a.id) : [];
  });
  await go(`#/album/${String(albums.at(-1) ?? 1)}`);
  const skeleton = ui.locator('[data-ui="skeleton"][data-state="page"]');
  await expect(skeleton).toBeVisible();
  await expect(skeleton).toHaveAttribute('role', 'status');
  await expect(ui.locator('[data-ui="album-view"]')).toBeVisible();
  await expect(skeleton).toHaveCount(0);
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, unknown> })
      ._invokeHandlers;
    handlers.set('library.album', (globalThis as { realAlbum?: unknown }).realAlbum);
  });
});

test('motion tokens the browser rejects still slide, and break nothing', async () => {
  // Both pass the theme schema's safe-value check; neither is valid for an animation.
  await ui.evaluate(() => {
    document.documentElement.style.setProperty('--ease-out', 'cubic-bezier(1.5, 0, 0, 1)');
    document.documentElement.style.setProperty('--dur-med', '-1ms');
  });
  const errors: Error[] = [];
  ui.on('pageerror', (e) => errors.push(e));
  const shown = ui.locator('[data-ui="notices"] > div');
  await notice('notice.undo.nothing');
  await notice('notice.undo.invalid');
  await expect(shown).toHaveCount(2);
  await clearLog();
  await shown.last().locator('button[aria-label]').click();
  await expect(shown).toHaveCount(1);
  await expect.poll(slides).toBe(1);
  await shown.first().locator('button[aria-label]').click();
  await expect(shown).toHaveCount(0);
  await expect(ui.locator('[data-ui="now-playing"]')).toBeVisible();
  expect(errors).toEqual([]);
  await ui.evaluate(() => {
    document.documentElement.style.removeProperty('--ease-out');
    document.documentElement.style.removeProperty('--dur-med');
  });
});

test('no looping animation is faster than its floor, whatever durations a theme sets', async () => {
  // Every --dur-* token at 1 ms, as a theme may set them; then each rule in the window's
  // stylesheets that loops plays on a probe, and its computed length is read (ADR-550).
  const loops = await ui.evaluate(() => {
    const root = document.documentElement;
    const durs = [...getComputedStyle(root)].filter((p) => p.startsWith('--dur-'));
    for (const d of durs) root.style.setProperty(d, '1ms');
    const rules: CSSStyleRule[] = [];
    const walk = (list: CSSRuleList): void => {
      for (const r of list) {
        if (r instanceof CSSStyleRule) rules.push(r);
        if ('cssRules' in r) walk((r as CSSGroupingRule).cssRules);
      }
    };
    for (const s of [...document.styleSheets, ...document.adoptedStyleSheets]) walk(s.cssRules);
    const out: { name: string; ms: number }[] = [];
    for (const r of rules) {
      const { animation, animationDuration, animationIterationCount } = r.style;
      if (!animation && !animationDuration) continue;
      // View transitions' pseudo-elements run the browser's own animations, once a navigation.
      if (!animation && r.selectorText.includes('::view-transition')) continue;
      const probe = document.createElement('div');
      probe.style.animation = animation;
      // Any other rule may set only the length of an animation another rule names (the skins'
      // parts): it counts as a loop unless it says otherwise.
      if (!animation) {
        probe.style.animationDuration = animationDuration;
        probe.style.animationIterationCount = animationIterationCount || 'infinite';
      }
      document.body.append(probe);
      const cs = getComputedStyle(probe);
      const names = animation ? cs.animationName.split(', ') : [r.selectorText];
      const counts = cs.animationIterationCount.split(', ');
      cs.animationDuration.split(', ').forEach((d, i) => {
        if (counts[i % counts.length] === 'infinite')
          out.push({ name: names[i % names.length] ?? '', ms: parseFloat(d) * 1000 });
      });
      probe.remove();
    }
    for (const d of durs) root.style.removeProperty(d);
    return { durs: durs.length, out };
  });
  expect(loops.durs).toBeGreaterThan(5);
  // The loops there are: Stage's drift, the import sheet's pulse, an unknown progress's sweep and
  // the skins' turn. Each holds its floor, and the drift its own.
  for (const name of ['drift', 'pulse', 'sweep', 'spin'])
    expect(
      loops.out.some((l) => l.name.includes(name)),
      name,
    ).toBe(true);
  for (const { name, ms } of loops.out)
    expect(ms, name).toBeGreaterThanOrEqual(name.includes('drift') ? 20_000 : 600);
});

test('under reduced motion nothing morphs, slides or plays its way out', async () => {
  await set('appearance.motion', 'reduced');
  await expect(ui.locator(':root')).toHaveAttribute('data-motion', 'reduced');
  await clearLog();
  await openAlbum();
  const rows = ui.locator('[data-ui="queue-section"][data-state="manual"] [role="row"]');
  await rows.first().click();
  await ui.keyboard.press('Alt+ArrowDown');
  await notice('notice.undo.nothing');
  await notice('notice.undo.invalid');
  const shown = ui.locator('[data-ui="notices"] > div');
  await expect(shown).toHaveCount(2);
  await shown.last().locator('button[aria-label]').click();
  await expect(shown).toHaveCount(1);
  await expect(ui.locator('[data-ui="notices"] [data-leaving]')).toHaveCount(0);
  await ui.waitForTimeout(400);
  expect(await transitions()).toEqual([]);
  expect(await slides()).toBe(0);
  expect((await css()).filter((n) => n.includes('notice-out'))).toEqual([]);
  await shown.first().locator('button[aria-label]').click();
  await set('appearance.motion', 'auto');
});
