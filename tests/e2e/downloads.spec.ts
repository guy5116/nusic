// One URL to a playable track (phase-2 §2.2) against the fake yt-dlp (ADR-100), which replays
// output captured from the real one, and the real ffmpeg. Nothing here reaches the network:
// net.request is replaced so any attempt is recorded and fails, and DNS answers from a table.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { parseFile, type IAudioMetadata } from 'music-metadata';
import { APP_NAME } from '../../src/shared/constants';
import { imageSize } from '../../src/tasks/image-size';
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

/**
 * Launches with the fake yt-dlp (unless `tools` is false), a managed folder and no network.
 * `again` relaunches the last profile as it was left. Downloads start without the 5–10 s
 * spacing (ADR-114).
 */
async function start(
  o: { tools?: boolean; env?: Record<string, string>; args?: string[]; again?: boolean } = {},
): Promise<void> {
  if (!o.again) {
    userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-'));
    music = mkdtempSync(join(tmpdir(), 'nusic-e2e-music-'));
    if (o.tools !== false) {
      await installFakeYtdlp(userData);
      await provideFfmpeg(userData);
    }
  }
  app = await launch({
    userData,
    env: { NUSIC_TEST_SPACING_MS: '0', ...o.env },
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
  if (o.again) return;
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
  const runs = fakeLog()
    .map((l) => l.split(' ').slice(1))
    .filter((r) => r[0] !== 'sleep');
  expect(runs.map((r) => r[0])).toEqual(['resolve', 'download']);
  for (const r of runs) expect(r.slice(-2)).toEqual(['--', IA]);
  expect(runs.flat()).not.toContain('--cookies-from-browser');
  expect(staged()).toEqual([]);

  // The notice is shown once. The same link again is a duplicate (phase-2 §2.3): skipped after
  // resolving, unless the user says "Download anyway".
  const sheet = ui.locator('[data-ui="import-sheet"]');
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(sheet).toHaveCount(0);
  await paste(IA);
  await expect(job).toHaveAttribute('data-state', 'skipped_duplicate', { timeout: 30_000 });
  await expect(job).toContainText('This song is already in your library.');
  expect(libraryFiles()).toHaveLength(1);
  await job.getByRole('button', { name: 'Download anyway' }).click();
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

/** Each format ends tagged, with the thumbnail cropped square by the tasks window (§2.4). */
test('post-processing: MP3 and Original files end tagged, with square art, named by template', async () => {
  test.setTimeout(120_000);
  await start();
  const job = ui.locator('[data-ui="download-job"]');
  const sheet = ui.locator('[data-ui="import-sheet"]');
  const square = async (file: string): Promise<IAudioMetadata> => {
    const m = await parseFile(file);
    const [art, ...more] = m.common.picture ?? [];
    expect(more).toEqual([]);
    expect(art?.format).toBe('image/jpeg');
    // The fake's thumbnail is 800×600: its centre square, kept at 600 px (500–1400).
    expect(imageSize(art?.data ?? new Uint8Array())).toEqual({ width: 600, height: 600 });
    return m;
  };

  // MP3 V0 by default; an album track goes {albumartist}/{album}/{track:02} - {title}.
  await paste('https://archive.org/details/nusic-album');
  await expect(job).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  const mp3 = join(music, APP_NAME, 'Nusic Test Band', 'Generated Album', '03 - Third Song.mp3');
  const a = await square(mp3);
  expect(a.format.tagTypes).toEqual(['ID3v2.4']);
  expect([a.common.title, a.common.album, a.common.albumArtist]).toEqual([
    'Third Song',
    'Generated Album',
    'Nusic Test Band',
  ]);
  expect([a.common.trackNumber, a.common.discNumber, a.common.year]).toEqual([3, 1, 2024]);
  expect(a.native['ID3v2.4']?.find((t) => t.id === 'TXXX:NUSIC_SOURCE')?.value).toBe(
    'https://archive.org/details/nusic-album',
  );

  // Original keeps the Opus stream; a title with no structured fields is parsed, and a song
  // with no album is a single.
  await sheet.getByRole('button', { name: 'Close', exact: true }).click();
  await ui.locator('[data-ui="sidebar"]').getByRole('button', { name: 'Import…' }).click();
  await sheet.locator('[data-ui="import-format"]').getByText('Original', { exact: true }).click();
  await ui.getByLabel('Link').fill('https://archive.org/details/nusic-song');
  await ui.getByRole('button', { name: 'Download', exact: true }).click();
  await expect(job).toContainText('Song of Tests');
  await expect(job).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  const opus = join(music, APP_NAME, 'Nusic Test Band', 'Singles', 'Song of Tests.opus');
  const s = await square(opus);
  expect([s.common.title, s.common.artist]).toEqual([
    'Song of Tests',
    'Nusic Test Band; Guest Singer',
  ]);
  expect(s.native.vorbis?.find((t) => t.id === 'NUSIC_SOURCE')?.value).toBe(
    'https://archive.org/details/nusic-song',
  );
  const downloads = fakeLog().filter((l) => l.split(' ')[1] === 'download');
  expect(downloads[0]).toContain('--audio-format mp3 --audio-quality 0');
  expect(downloads[1]).not.toContain('--audio-format');
  expect(downloads.every((l) => l.includes('--write-thumbnail'))).toBe(true);
  expect(staged()).toEqual([]);
  expect((await seen()).requests).toEqual([]);

  // Both are in the library and play.
  await job.getByRole('button', { name: 'Play' }).click();
  await expect(ui.locator('[data-ui="now-playing-title"]')).toHaveText('Song of Tests');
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

// The queue (phase-2 §2.3). `slow-N` links are the captured download with a 2 s pause in the
// middle and N in their IDs and titles; `flaky-N` fails its first download with HTTP 403.

const link = (scenario: string): string => `https://archive.org/details/nusic-${scenario}`;
const WORKING = ['resolving', 'downloading', 'postprocessing', 'tagging', 'filing', 'indexing'];

/** Queues these links one after another, as pasting them would. */
async function queue(urls: string[]): Promise<void> {
  const results = await ui.evaluate(async (list) => {
    const out = [];
    for (const url of list)
      out.push(
        await window.nusic.commands.dispatch({
          id: 'downloads.start',
          args: { url },
          origin: 'menu',
        }),
      );
    return out;
  }, urls);
  for (const r of results) expect(r.ok).toBe(true);
}

/** Opens the Downloads view and starts counting the most rows ever working at once. */
async function openDownloads(): Promise<void> {
  await ui.locator('[data-ui="sidebar"]').getByRole('link', { name: 'Downloads' }).click();
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Downloads');
  await ui.evaluate((working) => {
    const w = window as unknown as { most: number };
    w.most = 0;
    setInterval(() => {
      const rows = document.querySelectorAll<HTMLElement>('[data-ui="download-row"]');
      const now = [...rows].filter((r) => working.includes(r.dataset.state ?? '')).length;
      w.most = Math.max(w.most, now);
    }, 20);
  }, WORKING);
}
const most = (): Promise<number> => ui.evaluate(() => (window as unknown as { most: number }).most);
const row = (text: string) => ui.locator('[data-ui="download-row"]').filter({ hasText: text });
const states = (): Promise<(string | null)[]> =>
  ui
    .locator('[data-ui="download-row"]')
    .evaluateAll((rows) => rows.map((r) => r.getAttribute('data-state')));

test('queued downloads run two at a time; a waiting one can be canceled', async () => {
  test.setTimeout(120_000);
  await start();
  await openDownloads();
  await queue([1, 2, 3, 4].map((n) => link(`slow-${String(n)}`)).concat(link('stall-5')));
  // The fifth waits behind four: cancel it before it starts.
  const fifth = row('nusic-stall-5');
  await expect(fifth).toHaveAttribute('data-state', 'queued');
  await fifth.getByRole('button', { name: 'Cancel' }).click();
  await expect(fifth).toHaveAttribute('data-state', 'canceled');

  for (const n of [1, 2, 3, 4])
    await expect(row(`Prelude ${String(n)}`)).toHaveAttribute('data-state', 'done', {
      timeout: 60_000,
    });
  expect(await most()).toBe(2); // downloads.concurrency's default
  expect(libraryFiles()).toHaveLength(4);
  expect(fakeLog().some((l) => l.includes('nusic-stall-5'))).toBe(false);
  expect(staged()).toEqual([]);
});

test('pause sends running downloads back to the queue; resume finishes them', async () => {
  test.setTimeout(120_000);
  await start();
  await openDownloads();
  await queue([1, 2, 3].map((n) => link(`slow-${String(n)}`)));
  await expect.poll(states, { timeout: 30_000 }).toContain('downloading');
  await ui.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(states, { timeout: 30_000 }).toEqual(['queued', 'queued', 'queued']);
  await expect(ui.locator('[data-ui="download-pacing"]')).toContainText('Downloads are paused.');
  await expect.poll(staged).toEqual([]);
  expect(libraryFiles()).toEqual([]);

  await ui.getByRole('button', { name: 'Resume', exact: true }).click();
  await expect.poll(states, { timeout: 60_000 }).toEqual(['done', 'done', 'done']);
  expect(libraryFiles()).toHaveLength(3);
});

test('a restart mid-queue resumes it: jobs caught downloading start again', async () => {
  test.setTimeout(150_000);
  await start();
  await openDownloads();
  await queue([1, 2, 3].map((n) => link(`slow-${String(n)}`)));
  await expect
    .poll(async () => (await states()).filter((s) => s === 'downloading').length, {
      timeout: 30_000,
    })
    .toBe(2);
  await app.close();
  expect(libraryFiles()).toEqual([]);

  await start({ again: true });
  await openDownloads();
  await expect.poll(states, { timeout: 60_000 }).toEqual(['done', 'done', 'done']);
  expect(libraryFiles()).toHaveLength(3);
  expect(staged()).toEqual([]);
  // Each job caught downloading resolved again after the restart.
  const resolves = fakeLog().filter((l) => l.split(' ')[1] === 'resolve');
  expect(resolves).toHaveLength(5);
});

test('a failed download can be retried, alone or with every other failure', async () => {
  test.setTimeout(120_000);
  await start();
  await openDownloads();
  await queue([link('flaky-1'), link('flaky-2')]);
  await expect.poll(states, { timeout: 30_000 }).toEqual(['failed', 'failed']);
  await expect(row('Prelude 1')).toContainText('The site refused the download.');

  // The history's log excerpt, over IPC and in its dialog.
  const listed = await ui.evaluate(() => window.nusic.downloads.list({}));
  if (!listed.ok) throw new Error(listed.error.code);
  expect(listed.value.jobs.map((j) => [j.title, j.status, j.error?.code])).toEqual([
    ['Prelude 1', 'failed', 'HTTP_403'],
    ['Prelude 2', 'failed', 'HTTP_403'],
  ]);
  const id = listed.value.jobs[0]?.id ?? '';
  expect(await ui.evaluate((jobId) => window.nusic.downloads.log({ id: jobId }), id)).toEqual({
    ok: true,
    value: { lines: ['ERROR: unable to download video data: HTTP Error 403: Forbidden'] },
  });
  expect(await ui.evaluate(() => window.nusic.downloads.log({ id: '' }))).toMatchObject({
    ok: false,
  });
  await row('Prelude 1').getByRole('button', { name: 'Log' }).click();
  const dialog = ui.locator('[data-ui="download-log"]');
  await expect(dialog).toContainText('HTTP Error 403: Forbidden');
  await ui.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await row('Prelude 1').getByRole('button', { name: 'Retry' }).click();
  await expect(row('Prelude 1')).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  await ui.getByRole('button', { name: 'Retry all failed' }).click();
  await expect(row('Prelude 2')).toHaveAttribute('data-state', 'done', { timeout: 60_000 });
  expect(libraryFiles()).toHaveLength(2);
});
