// One URL to a playable track (phase-2 §2.2) against the fake yt-dlp (ADR-100), which replays
// output captured from the real one, and the real ffmpeg. Nothing here reaches the network:
// net.request is replaced so any attempt is recorded and fails, and DNS answers from a table.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { parseFile } from 'music-metadata';
import { APP_NAME } from '../../src/shared/constants';
import { installFakeYtdlp, provideFfmpeg } from '../fixtures/fake-tools/install';
import { launch, uiWindow } from './launch';

interface Seen {
  requests: string[];
  dialogs: string[];
  lookups: string[];
}

const IA = 'https://archive.org/details/musopen-chopin/Prelude+Op.+28+no.+14.mp3';

let app: ElectronApplication;
let ui: Page;
let userData: string;
let music: string;

/** Launches with the fake yt-dlp (unless `tools` is false), a managed folder and no network. */
async function start(
  o: { tools?: boolean; env?: Record<string, string>; args?: string[] } = {},
): Promise<void> {
  userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
  music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
  if (o.tools !== false) {
    await installFakeYtdlp(userData);
    await provideFfmpeg(userData);
  }
  app = await launch({
    userData,
    ...(o.env ? { env: o.env } : {}),
    ...(o.args ? { args: o.args } : {}),
  });
  await app.evaluate(({ app: a, dialog, net }, dir) => {
    const seen: Seen = { requests: [], dialogs: [], lookups: [] };
    (globalThis as { seen?: Seen }).seen = seen;
    net.request = (opts) => {
      seen.requests.push(typeof opts === 'string' ? opts : String(opts.url));
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = (...args: unknown[]) => {
      seen.dialogs.push((args.at(-1) as { message: string }).message);
      // The first button (I understand, Download) unless a test says otherwise.
      const response = (globalThis as { answer?: number }).answer ?? 0;
      return Promise.resolve({ response, checkboxChecked: false });
    };
    // The URL screen resolves the host (security.md §4): answer with a public address.
    const dns = process.getBuiltinModule('node:dns/promises');
    dns.lookup = ((host: string) => {
      seen.lookups.push(host);
      return Promise.resolve([{ address: '207.241.224.2', family: 4 }]);
    }) as unknown as typeof dns.lookup;
    process.getBuiltinModule('node:module').syncBuiltinESMExports();
    a.setPath('music', dir);
  }, music);
  ui = await uiWindow(app);
  const added = await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'library.addFolder',
      args: { mode: 'managed' },
      origin: 'menu',
    }),
  );
  expect(added.ok).toBe(true);
}

/** Processes that might hold the app open, for a close that hangs. */
function running(): string {
  const win = process.platform === 'win32';
  const out = spawnSync(
    win ? 'tasklist' : 'ps',
    win ? ['/fo', 'csv', '/nh'] : ['-eo', 'pid,ppid,comm'],
    {
      encoding: 'utf8',
    },
  ).stdout;
  return out
    .split(/\r?\n/)
    .filter((l) => /electron|node|yt-dlp|ffmpeg|ffprobe|deno|taskkill/i.test(l))
    .join(' | ');
}

test.afterEach(async () => {
  // Windows CI once hung here past the 60 s hook timeout. If it happens again, the failure names
  // what was still running (CI logs need a login; the error message doesn't).
  let timer: NodeJS.Timeout | undefined;
  const hung = new Promise<string>((resolve) => {
    timer = setTimeout(() => {
      resolve(running());
    }, 30_000);
  });
  const r = await Promise.race([app.close().then(() => null), hung]);
  clearTimeout(timer);
  if (r !== null) {
    app.process().kill();
    throw new Error(`app.close() hung for 30 s; running: ${r}`);
  }
});

const seen = (): Promise<Seen> =>
  app.evaluate(() => (globalThis as unknown as { seen: Seen }).seen);
const fakeLog = (): string[] => {
  const file = join(userData, 'toolhome', 'fake-yt-dlp.log');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};
const staged = (): string[] => {
  const dir = join(userData, 'staging');
  return existsSync(dir) ? readdirSync(dir) : [];
};
const libraryFiles = (): string[] =>
  readdirSync(join(music, APP_NAME), { recursive: true, encoding: 'utf8' }).filter((f) =>
    f.endsWith('.mp3'),
  );

async function paste(url: string): Promise<void> {
  // The sidebar's Import button; the empty library's Paste a link goes once a track is in.
  await ui.locator('[data-ui="sidebar"]').getByRole('button', { name: 'Import…' }).click();
  await ui.getByLabel('Link').fill(url);
  await ui.getByRole('button', { name: 'Download', exact: true }).click();
}

test('a pasted link becomes a tagged, filed, playable track', async () => {
  test.setTimeout(90_000);
  await start();
  await paste(IA);
  const job = ui.locator('[data-ui="download-job"]');
  await expect(job).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  await expect(job).toContainText('Prelude Op. 28 no. 14');

  // Named per naming.md: {artist}/Singles/{title}.mp3 under the managed folder.
  const file = join(music, APP_NAME, 'aaron@musopen.org', 'Singles', 'Prelude Op. 28 no. 14.mp3');
  expect(existsSync(file)).toBe(true);
  expect(libraryFiles()).toHaveLength(1);
  const tags = await parseFile(file);
  expect(tags.common.title).toBe('Prelude Op. 28 no. 14');
  expect(tags.common.artist).toBe('aaron@musopen.org');
  expect(tags.common.album).toBeUndefined(); // the fixture's own tags are gone

  await job.getByRole('button', { name: 'Play' }).click();
  const bar = ui.locator('[data-ui="now-playing"]');
  await expect(bar).toHaveAttribute('data-state', 'playing');
  await expect(bar.locator('[data-ui="now-playing-title"]')).toHaveText('Prelude Op. 28 no. 14');

  const s = await seen();
  expect(s.dialogs).toEqual(['Before you download']);
  expect(s.requests).toEqual([]);
  expect(s.lookups).toEqual(['archive.org']);
  const runs = fakeLog().map((l) => l.split(' ').slice(1));
  expect(runs.map((r) => r[0])).toEqual(['resolve', 'download']);
  for (const r of runs) expect(r.slice(-2)).toEqual(['--', IA]);
  expect(runs.flat()).not.toContain('--cookies-from-browser');
  expect(staged()).toEqual([]);

  // The notice is shown once; the second download goes straight ahead.
  const sheet = ui.locator('[data-ui="import-sheet"]');
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await paste(IA);
  await expect.poll(() => libraryFiles().length, { timeout: 60_000 }).toBe(2);
  await expect(job).toHaveAttribute('data-state', 'done');
  expect((await seen()).dialogs).toHaveLength(1);
  expect(libraryFiles().sort()).toEqual(
    [
      join('aaron@musopen.org', 'Singles', 'Prelude Op. 28 no. 14 (2).mp3'),
      join('aaron@musopen.org', 'Singles', 'Prelude Op. 28 no. 14.mp3'),
    ].sort(),
  );
});

test('cancel kills the download and its process tree and adds nothing', async () => {
  await start();
  await paste('https://archive.org/details/nusic-stall');
  const job = ui.locator('[data-ui="download-job"]');
  await expect(job).toHaveAttribute('data-state', 'downloading', { timeout: 30_000 });
  await expect.poll(() => fakeLog().some((l) => l.endsWith(' sleep'))).toBe(true);
  await job.getByRole('button', { name: 'Cancel' }).click();
  await expect(job).toHaveAttribute('data-state', 'canceled');
  await expect(job).toContainText('Download canceled. Nothing was added.');

  const pids = fakeLog().map((l) => Number(l.split(' ')[0]));
  expect(pids).toHaveLength(3); // resolve, download, and the download's child
  const alive = (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch {
      return false;
    }
  };
  await expect.poll(() => pids.filter(alive)).toEqual([]);
  await expect.poll(staged).toEqual([]);
  expect(libraryFiles()).toEqual([]);
});

test('a refused link starts nothing and says why', async () => {
  await start();
  const refusals: [string, string][] = [
    ['file:///etc/passwd', 'Only http and https links can be imported.'],
    ['http://127.0.0.1:8080/x', 'That link points to this computer or your local network.'],
    ['https://user:pw@www.youtube.com/watch?v=abc', "user name or password can't be imported"],
    // Streaming services are metadata sources only (CLAUDE.md hard rules).
    ['https://open.spotify.com/track/abc', 'can download from YouTube, YouTube Music'],
    ['https://example.com/song.mp3', 'can download from YouTube, YouTube Music'],
  ];
  await ui.locator('[data-ui="sidebar"]').getByRole('button', { name: 'Import…' }).click();
  for (const [url, why] of refusals) {
    await ui.getByLabel('Link').fill(url);
    await ui.getByRole('button', { name: 'Download', exact: true }).click();
    await expect(ui.locator('[data-ui="import-refused"]')).toContainText(why);
  }
  await expect(ui.locator('[data-ui="download-job"]')).toHaveCount(0);
  const s = await seen();
  expect([s.dialogs, s.requests, s.lookups]).toEqual([[], [], []]);
  expect(fakeLog()).toEqual([]);
});

test('a deep link only fills the sheet; downloading it asks natively first', async () => {
  const deepLink = `nusic://import?url=${encodeURIComponent(IA)}`;
  await start({ args: ['--', deepLink] });
  const field = ui.getByLabel('Link');
  await expect(field).toHaveValue(IA);
  // Nothing ran and nothing was looked up for the link itself (security.md §4).
  expect(fakeLog()).toEqual([]);
  expect((await seen()).lookups).toEqual([]);

  // The sheet is themable, so a link from outside is confirmed in a native dialog (ADR-107).
  await app.evaluate(() => {
    (globalThis as { answer?: number }).answer = 1; // Cancel
  });
  const sheet = ui.locator('[data-ui="import-sheet"]');
  await sheet.getByRole('button', { name: 'Download', exact: true }).click();
  await expect.poll(async () => (await seen()).dialogs).toEqual(['Download this link?']);
  expect(fakeLog()).toEqual([]);
  expect((await seen()).lookups).toEqual([]);

  await app.evaluate(() => {
    (globalThis as { answer?: number }).answer = 0;
  });
  await sheet.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(ui.locator('[data-ui="download-job"]')).toHaveAttribute('data-state', 'done', {
    timeout: 60_000,
  });
  expect((await seen()).dialogs).toEqual([
    'Download this link?',
    'Download this link?',
    'Before you download',
  ]);
});

test('offline mode refuses a download before anything runs', async () => {
  await start();
  await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: true }));
  await paste(IA);
  await expect(ui.locator('[data-ui="import-refused"]')).toHaveText('Offline mode is on.');
  const s = await seen();
  expect([s.dialogs, s.requests, s.lookups]).toEqual([[], [], []]);
  expect(fakeLog()).toEqual([]);
});

test('a missing tool sends the user to Download tools to consent to an install', async () => {
  // No managed tools, and nothing on PATH.
  await start({ tools: false, env: { PATH: mkdtempSync(join(tmpdir(), 'nusic-e2e-path-')) } });
  await paste(IA);
  await expect(ui.locator('[data-ui="import-sheet"]')).toHaveCount(0);
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Download tools');
  await expect(ui.locator('[data-ui="notices"]')).toContainText(
    'Install yt-dlp to download music.',
  );
  const s = await seen();
  expect(s.requests).toEqual([]); // installing waits for consent in its own dialog
  expect(s.lookups).toEqual([]);
});
