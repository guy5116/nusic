// Milestone 5.3 (phase-5-desktop-integration.md §5.3): the command line through single-instance
// forwarding (each "second launch" here is a real second process on the same profile), files and
// folders dropped on the window, and the opt-in clipboard check. Nothing here may reach the
// network: main's net client is stubbed to count and refuse.
import { spawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { id3v24 } from '../../scripts/lib/id3';
import { appCommand, engineWindow, fixtureDir, launch, uiWindow } from './launch';

test.describe.configure({ mode: 'serial' });

const SONGS = [
  { title: 'Blue Train', artist: 'Ann' },
  { title: 'Blue Moon', artist: 'Bo' },
  { title: 'Red Light', artist: 'Cy' },
];

let app: ElectronApplication;
let ui: Page;
let userData: string;
let base: string;
let music: string;

/** A short MP3 under a tag of our own (the fixture's tag stripped). */
function song(dir: string, i: number): string {
  const b = readFileSync(join(fixtureDir, 'sine-cbr.mp3'));
  const start =
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0;
  const s = SONGS[i] ?? { title: '', artist: '' };
  const file = join(dir, `0${String(i + 1)}.mp3`);
  const tags = id3v24({ ...s, album: 'Mix', track: String(i + 1) });
  writeFileSync(file, Buffer.concat([tags, b.subarray(start)]));
  return file;
}

test.beforeAll(async () => {
  userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-cli-'));
  base = mkdtempSync(join(tmpdir(), 'nusic-e2e-cli-files-'));
  music = join(base, 'Music');
  mkdirSync(music);
  SONGS.forEach((_, i) => song(music, i));
  mkdirSync(join(base, 'lists'));
  writeFileSync(join(base, 'lists', 'mix.txt'), 'Ann - Blue Train\nNobody - Nothing\n');
  writeFileSync(join(base, 'notes.pdf'), '%PDF-1.4');
  app = await launch({ userData });
  ui = await uiWindow(app);
  await engineWindow(app);
  await app.evaluate(({ dialog, net }) => {
    const seen = { requests: [] as string[], dialogs: [] as { message: string; detail: string }[] };
    (globalThis as { seen?: typeof seen }).seen = seen;
    net.request = (opts) => {
      seen.requests.push(typeof opts === 'string' ? opts : String(opts.url));
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = (...args: unknown[]) => {
      const o = args.at(-1) as { message: string; detail?: string };
      seen.dialogs.push({ message: o.message, detail: o.detail ?? '' });
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
  });
});

test.afterAll(async () => {
  const requests = await app.evaluate(
    () => (globalThis as { seen?: { requests: string[] } }).seen?.requests ?? [],
  );
  await app.close();
  expect(requests).toEqual([]);
});

const seen = () =>
  app.evaluate(
    () =>
      (globalThis as { seen?: { dialogs: { message: string; detail: string }[] } }).seen?.dialogs ??
      [],
  );

const dispatch = (id: string, args: object = {}) =>
  ui.evaluate(([i, a]) => window.nusic.commands.dispatch({ id: i, args: a, origin: 'menu' }), [
    id,
    args,
  ] as const);

/** Shows or hides the main window; whether it is visible. */
const shown = (show?: boolean) =>
  app.evaluate(({ BrowserWindow }, v) => {
    const win = BrowserWindow.getAllWindows().find((w) =>
      w.webContents.getURL().includes('/renderer/'),
    );
    if (v === true) win?.show();
    if (v === false) win?.hide();
    return win?.isVisible();
  }, show);

/** Launches Nusic again with `args` on the same profile, and waits for it to hand over and exit. */
async function second(args: string[], cwd?: string): Promise<{ code: number | null; out: string }> {
  const cmd = appCommand(args);
  const env = { ...process.env, NUSIC_USER_DATA: userData };
  const child = spawn(cmd.exe, cmd.args, { env, stdio: ['ignore', 'pipe', 'ignore'], cwd });
  let out = '';
  child.stdout.on('data', (b: Buffer) => {
    out += b.toString('utf8');
  });
  const code = await new Promise<number | null>((resolve) => child.once('exit', resolve));
  return { code, out };
}

/** The one JSON line `--status` prints. */
const statusOf = (out: string): unknown =>
  JSON.parse(out.split('\n').find((l) => l.startsWith('{')) ?? 'null');

const draft = () => ui.locator('[data-ui="imports-view"][data-state="draft"]');

test('dropped songs and a playlist file are asked about natively, then added', async () => {
  // Files the page makes itself carry no path: nothing reaches main.
  await ui.evaluate(() => window.nusic.dropFiles([new File(['x'], 'x.m3u')]));
  expect(await seen()).toEqual([]);
  // A browser's image drag carries such a file and a link: the link still counts.
  await ui.evaluate(() => {
    const dt = new DataTransfer();
    dt.items.add(new File(['x'], 'cover.jpg'));
    dt.setData('text/uri-list', 'https://www.youtube.com/watch?v=drag');
    window.dispatchEvent(
      new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
  });
  const dragged = ui.locator('[data-ui="import-card"]', { hasText: 'watch?v=drag' });
  await expect(dragged).toHaveAttribute('data-state', 'waiting');
  await ui.keyboard.press('Escape');
  expect(await seen()).toEqual([]);

  await ui.evaluate(() => {
    const input = document.createElement('input');
    input.type = 'file';
    input.multiple = true;
    input.id = 'drop-files';
    document.body.append(input);
  });
  const files = [join(music, '01.mp3'), join(base, 'lists', 'mix.txt'), join(base, 'notes.pdf')];
  await ui.setInputFiles('#drop-files', files);
  await ui.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#drop-files');
    const dt = new DataTransfer();
    for (const f of input?.files ?? []) dt.items.add(f);
    window.dispatchEvent(
      new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
    );
    input?.remove();
  });
  await expect.poll(async () => (await seen()).length).toBe(1);
  const [asked] = await seen();
  expect(asked?.message).toBe('Add what you dropped?');
  expect(asked?.detail).toContain('Music to your library');
  expect(asked?.detail).toContain('mix.txt');
  expect(asked?.detail).toContain('Leave out 1 other item');
  await expect
    .poll(
      async () => {
        const r = await ui.evaluate(() => window.nusic.library.roots({}));
        return r.ok ? r.value.tracks : 0;
      },
      { timeout: 30_000 },
    )
    .toBe(SONGS.length);
  await expect(draft()).toBeVisible();
  expect((await dispatch('import.discard')).ok).toBe(true);
  await expect(draft()).toHaveCount(0);
});

test('--play from a second launch plays what a library search finds', async () => {
  // The search index fills in just after the scan.
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.library.search({ query: 'blue' }));
      return r.ok ? r.value.trackTotal : 0;
    })
    .toBe(2);
  const { code } = await second(['--play', 'blue']);
  expect(code).toBe(0);
  await expect
    .poll(async () => {
      const r = await ui.evaluate(() => window.nusic.player.snapshot({}));
      return r.ok ? [r.value.source, r.value.upcoming.length] : null;
    })
    .toEqual([{ kind: 'search', name: 'blue' }, 1]);
  const engine = await engineWindow(app);
  await expect
    .poll(() => engine.evaluate(() => window.nusicEngineDebug.state().paused))
    .toBe(false);

  await second(['--play', 'no such song']);
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'No songs in your library match “no such song”.',
  );
});

test('--status prints what plays as JSON, never raising the window or starting Nusic', async () => {
  const status = async (): Promise<unknown> => {
    const r = await second(['--status']);
    expect(r.code).toBe(0);
    return statusOf(r.out);
  };
  await shown(false);
  const blue = expect.stringMatching(/^Blue (Train|Moon)$/);
  await expect
    .poll(status, { timeout: 20_000 })
    .toMatchObject({ running: true, state: 'playing', title: blue, duration: 3 });
  expect((await dispatch('playback.pause')).ok).toBe(true);
  await expect
    .poll(status, { timeout: 20_000 })
    .toMatchObject({ running: true, state: 'paused', title: blue });
  expect(await shown()).toBe(false);
  await shown(true);

  // Nothing runs on this profile: it says so and exits, without opening anything.
  const cmd = appCommand(['--status']);
  const env = { ...process.env, NUSIC_USER_DATA: mkdtempSync(join(tmpdir(), 'nusic-e2e-')) };
  const alone = spawn(cmd.exe, cmd.args, { env, stdio: ['ignore', 'pipe', 'ignore'] });
  let out = '';
  alone.stdout.on('data', (b: Buffer) => (out += b.toString('utf8')));
  expect(await new Promise((resolve) => alone.once('exit', resolve))).toBe(0);
  expect(statusOf(out)).toEqual({ running: false, state: 'stopped' });
});

test('--import and --add from a second launch show the file and the link, waiting', async () => {
  // From the tray too: the window comes back to show them.
  await shown(false);
  // A relative path is read from the directory the command ran in.
  expect((await second(['--import', join('lists', 'mix.txt')], base)).code).toBe(0);
  await expect(draft()).toBeVisible();
  await expect(draft()).toContainText('mix');
  expect(await shown()).toBe(true);
  expect((await dispatch('import.discard')).ok).toBe(true);

  await shown(false);
  const link = 'https://www.youtube.com/watch?v=cli';
  await second(['--add', link]);
  const card = ui.locator('[data-ui="import-card"]', { hasText: link });
  await expect(card).toHaveAttribute('data-state', 'waiting');
  expect(await shown()).toBe(true);
  await ui.keyboard.press('Escape');

  // A refused deep link does nothing at all: not even raise the window (ADR-331).
  await shown(false);
  expect((await second(['--', 'nusic://playback.toggle'])).code).toBe(0);
  expect(await shown()).toBe(false);
  await shown(true);
});

test('the clipboard check offers a new link as the window gains focus, only when on', async () => {
  /** Puts `text` on the (stubbed) clipboard, and gains focus unless `focus` is false. */
  const offer = async (text: string, focus = true): Promise<void> => {
    await app.evaluate(
      ({ BrowserWindow, clipboard }, [t, f]) => {
        clipboard.readText = () => Promise.resolve(t);
        const win = BrowserWindow.getAllWindows().find((w) =>
          w.webContents.getURL().includes('/renderer/'),
        );
        if (f) win?.emit('focus');
      },
      [text, focus] as const,
    );
  };
  const cards = ui.locator('[data-ui="import-card"]');
  const off = 'https://www.youtube.com/watch?v=off';
  await offer(off);
  const on = 'https://www.youtube.com/watch?v=clip';
  // The window may still gain focus for real from the last test: let that find the next link.
  await offer(`  ${on}\n`, false);
  await ui.evaluate(() => window.nusic.settings.set({ id: 'import.clipboard', value: true }));
  await offer(`  ${on}\n`);
  await expect(cards.filter({ hasText: on })).toHaveAttribute('data-state', 'waiting');
  await expect(cards.filter({ hasText: off })).toHaveCount(0);
  // Text that is not just one link is never offered.
  await offer('https://www.youtube.com/watch?v=a and https://www.youtube.com/watch?v=b');
  await expect(cards.filter({ hasText: 'v=a' })).toHaveCount(0);
  await ui.keyboard.press('Escape');
  // Only the drop asked anything; nothing was looked up.
  expect((await seen()).map((d) => d.message)).toEqual(['Add what you dropped?']);
});
