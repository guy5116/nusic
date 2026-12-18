// Milestone 5.5 (phase-5 §5.5, security.md §6): the LAN remote over loopback. Pairing asks
// natively, shows the link as a QR code, and the page (in a window of its own, as a phone's
// browser would load it) controls playback on the host. A guest only requests songs, which wait
// for the host. The token stays out of the URL and the logs; the server stops when turned off
// and on quit.
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import i18next from 'i18next';
import { id3v24 } from '../../scripts/lib/id3';
import { APP_NAME } from '../../src/shared/constants';
import { fixtureDir, launch, uiWindow } from './launch';

// The app's own words, as src/shared/i18n builds them (Playwright can't import its JSON module).
const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  resources: {
    en: {
      translation: JSON.parse(
        readFileSync(join(import.meta.dirname, '../../src/shared/i18n/en.json'), 'utf8'),
      ) as object,
    },
  },
  initAsync: false,
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});
const t = (key: string, options: Record<string, unknown> = {}): string => i18n.t(key, options);

const userData = mkdtempSync(join(tmpdir(), 'nusic-e2e-remote-'));
const root = join(mkdtempSync(join(tmpdir(), 'nusic-e2e-remote-lib-')), 'Party Mix');
let app: ElectronApplication;
let ui: Page;
let port = 0;
/** Every token shown, to look for in the logs. */
const tokens: string[] = [];

test.describe.configure({ mode: 'serial' });

/** A port the OS isn't using right now; other test runs may share this machine. */
function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const a = s.address();
      const p = typeof a === 'object' && a ? a.port : 0;
      s.close(() => {
        resolve(p);
      });
    });
  });
}

function call(
  path: string,
  opts: { token?: string; host?: string; body?: object } = {},
): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: '127.0.0.1',
        port,
        path,
        method: opts.body ? 'POST' : 'GET',
        headers: {
          Host: opts.host ?? `127.0.0.1:${String(port)}`,
          ...(opts.token ? { Authorization: `Bearer ${opts.token}` } : {}),
          ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
        },
      },
      (res) => {
        let body = '';
        res.setEncoding('utf8');
        res.on('data', (c: string) => (body += c));
        res.on('end', () => {
          resolve({ status: res.statusCode ?? 0, body });
        });
      },
    );
    req.on('error', reject);
    if (opts.body) req.write(JSON.stringify(opts.body));
    req.end();
  });
}

interface Asked {
  message: string;
  detail?: string;
  buttons: string[];
  defaultId?: number;
  cancelId?: number;
}
const asked = (): Promise<Asked[]> =>
  app.evaluate(() => (globalThis as unknown as { asked: Asked[] }).asked);

/** Shows the pairing code for `role` and returns its link. */
async function pair(role: 'pairPhone' | 'inviteGuest'): Promise<string> {
  await ui.getByRole('button', { name: t(`remote.${role}`) }).click();
  const dialog = ui.locator('[data-ui="remote-pairing"]');
  await expect(dialog.locator('[data-ui="remote-qr"] path')).toHaveAttribute('d', /^M\d/);
  const link = (await dialog.locator('[data-ui="remote-link"]').textContent()) ?? '';
  await dialog.getByRole('button', { name: t('remote.pairing.done') }).click();
  await expect(dialog).toHaveCount(0);
  return link;
}

function tokenOf(link: string): string {
  const token = /#t=([A-Za-z0-9_-]{22})$/.exec(link)?.[1] ?? '';
  tokens.push(token);
  return token;
}

test.beforeAll(async () => {
  mkdirSync(root, { recursive: true });
  // The CBR fixture without its own tags, so each copy gets its own.
  const b = readFileSync(join(fixtureDir, 'seek-cbr.mp3'));
  const body = b.subarray(
    b.subarray(0, 3).toString('latin1') === 'ID3'
      ? 10 + (((b[6] ?? 0) << 21) | ((b[7] ?? 0) << 14) | ((b[8] ?? 0) << 7) | (b[9] ?? 0))
      : 0,
  );
  for (const [file, title] of [
    ['01.mp3', 'Opening Night'],
    ['02.mp3', 'Second Wind'],
    ['03.mp3', 'Third Round'],
  ] as const)
    writeFileSync(join(root, file), Buffer.concat([id3v24({ title, artist: 'Ann' }), body]));
  port = await freePort();
  app = await launch({ userData });
  ui = await uiWindow(app);
  await app.evaluate(({ dialog }, f) => {
    const g = globalThis as { asked?: unknown[] };
    g.asked = [];
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [f] });
    // Every native question is answered with its first button (Turn on, Show the code).
    dialog.showMessageBox = (...args: unknown[]) => {
      g.asked?.push(args.at(-1));
      return Promise.resolve({ response: 0, checkboxChecked: false });
    };
  }, root);
  await ui.evaluate(
    async ([p]) => {
      await window.nusic.settings.set({ id: 'remote.address', value: '127.0.0.1' });
      await window.nusic.settings.set({ id: 'remote.port', value: p });
      await window.nusic.commands.dispatch({
        id: 'library.addFolder',
        args: { mode: 'watched' },
        origin: 'menu',
      });
    },
    [port] as const,
  );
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

let closed = false;
test.afterAll(async () => {
  if (!closed) await app.close();
});

test('pairs a phone after asking natively, and the phone controls playback', async () => {
  await ui.evaluate(() => {
    window.location.hash = '#/remote';
  });
  const state = ui.locator('[data-ui="remote-state"]');
  await expect(state).toHaveAttribute('data-state', 'off');
  await expect(ui.locator('[data-ui="remote-bar"]')).toHaveCount(0);

  const link = await pair('pairPhone');
  expect(link).toMatch(new RegExp(`^http://127\\.0\\.0\\.1:${String(port)}/#t=[A-Za-z0-9_-]{22}$`));
  const token = tokenOf(link);
  // Both questions were native, said what matters, and default to Cancel.
  const questions = await asked();
  expect(questions.map((q) => q.message)).toEqual([
    t('dialog.remoteEnable.message'),
    t('dialog.remotePair.owner.message'),
  ]);
  expect(questions[0]?.detail).toContain('plain HTTP');
  expect(questions[0]?.detail).toContain('firewall');
  expect(questions[0]?.detail).toContain(`127.0.0.1`);
  for (const q of questions) {
    expect(q.buttons[q.cancelId ?? -1]).toBe(t('dialog.cancel'));
    expect(q.defaultId).toBe(q.cancelId);
  }
  await expect(state).toHaveAttribute('data-state', 'on');
  await expect(ui.locator('[data-ui="remote-bar"]')).toContainText(`127.0.0.1:${String(port)}`);
  await expect(ui.locator('[data-ui="remote-device"]')).toHaveAttribute('data-state', 'owner');

  // The phone: the page loads in a window of its own, from the link as scanned.
  const opened = app.waitForEvent('window');
  await app.evaluate(({ BrowserWindow }, url) => {
    const w = new BrowserWindow({
      show: false,
      webPreferences: { partition: 'remote-e2e-phone', sandbox: true, contextIsolation: true },
    });
    void w.loadURL(url);
  }, link);
  const phone = await opened;
  await phone.waitForLoadState('domcontentloaded');
  await expect(phone.locator('[data-ui="remote-now"]')).toContainText(t('remoteWeb.nothing'));
  // The token left the address bar (and history) as soon as the page read it.
  expect(phone.url()).toBe(`http://127.0.0.1:${String(port)}/`);
  expect(await phone.evaluate(() => document.title)).toBe(t('remoteWeb.title'));

  const search = phone.locator('[data-ui="remote-search"]');
  await search.fill('Opening');
  const results = phone.locator('[data-ui="remote-results"] [data-ui="remote-track"]');
  await expect(results).toHaveCount(1);
  await results.getByRole('button', { name: t('remoteWeb.playNow') }).click();
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'playing');
  await expect(ui.locator('[data-ui="now-playing-title"]')).toHaveText('Opening Night');
  const toggle = phone.locator('[data-ui="remote-toggle"]');
  await expect(toggle).toHaveAttribute('data-state', 'playing');
  await expect(phone.locator('[data-ui="remote-now"] h1')).toHaveText('Opening Night');

  await toggle.click();
  await expect(ui.locator('[data-ui="now-playing"]')).toHaveAttribute('data-state', 'paused');
  await expect(toggle).toHaveAttribute('data-state', 'paused');

  await search.fill('Third');
  await expect(results).toHaveCount(1);
  await expect(results).toContainText('Third Round');
  await results.getByRole('button', { name: t('remoteWeb.add') }).click();
  await expect(phone.locator('[data-ui="remote-status"]')).toHaveText(t('remoteWeb.added'));
  await expect(phone.locator('[data-ui="remote-up-next"]')).toContainText('Third Round');

  // Plain checks against the same server: a foreign Host, no token, a refused command.
  expect((await call('/api/state', { token, host: `evil.example:${String(port)}` })).status).toBe(
    421,
  );
  expect((await call('/api/state')).status).toBe(401);
  expect(
    (await call('/api/command', { token, body: { id: 'queue.clear', args: {} } })).status,
  ).toBe(403);
  await app.evaluate(({ BrowserWindow }) => {
    for (const w of BrowserWindow.getAllWindows())
      if (w.webContents.getURL().startsWith('http://127.0.0.1')) w.destroy();
  });
});

test('a guest only requests songs, which wait for the host, until removed', async () => {
  const link = await pair('inviteGuest');
  const token = tokenOf(link);
  expect(
    (await call('/api/command', { token, body: { id: 'playback.toggle', args: {} } })).status,
  ).toBe(403);
  const found = JSON.parse((await call('/api/search?q=Second', { token })).body) as {
    tracks: { id: number; title: string }[];
  };
  expect(found.tracks.map((x) => x.title)).toEqual(['Second Wind']);
  // Nothing a guest sees names a file.
  expect(JSON.stringify(found)).not.toMatch(/\.mp3|Party Mix|\//);
  const asks = await call('/api/command', {
    token,
    body: { id: 'party.request', args: { trackId: found.tracks[0]?.id } },
  });
  expect(asks.status).toBe(200);

  const request = ui.locator('[data-ui="remote-request"]');
  await expect(request).toContainText('Second Wind');
  await request.getByRole('button', { name: t('remote.approve') }).click();
  await expect(request).toHaveCount(0);
  await expect
    .poll(async () => {
      const r = await call('/api/state', { token });
      return (JSON.parse(r.body) as { upNext: { title: string }[] }).upNext.map((x) => x.title);
    })
    .toContain('Second Wind');

  const guest = ui.locator('[data-ui="remote-device"][data-state="guest"]');
  await guest.getByRole('button', { name: t('remote.remove') }).click();
  await expect(guest).toHaveCount(0);
  expect((await call('/api/state', { token })).status).toBe(401);
});

test('stops when turned off, and no token reached the log', async () => {
  await ui
    .locator('[data-ui="remote-bar"]')
    .getByRole('button', { name: t('remote.turnOff') })
    .click();
  await expect(ui.locator('[data-ui="remote-bar"]')).toHaveCount(0);
  await expect(ui.locator('[data-ui="remote-state"]')).toHaveAttribute('data-state', 'off');
  await expect(call('/')).rejects.toThrow();
  const links = await ui.evaluate(() => document.body.innerText);
  expect(links).not.toMatch(/#t=/);
  const logs = join(userData, 'logs');
  const text = readdirSync(logs)
    .map((f) => readFileSync(join(logs, f), 'utf8'))
    .join('\n');
  expect(text).toContain('remote on');
  expect(text).toContain('remote refused');
  expect(tokens).toHaveLength(2);
  for (const token of tokens) expect(text).not.toContain(token);
});

test('stops on quit', async () => {
  const r = await ui.evaluate(() =>
    window.nusic.commands.dispatch({ id: 'remote.enable', args: {}, origin: 'menu' }),
  );
  expect(r.ok).toBe(true);
  await expect.poll(async () => (await call('/')).status).toBe(200);
  closed = true;
  await app.close();
  await expect(call('/')).rejects.toThrow();
  const logs = join(userData, 'logs');
  const lines = readdirSync(logs)
    .flatMap((f) => readFileSync(join(logs, f), 'utf8').split('\n'))
    .filter((l) => /remote (on|off)/.test(l));
  expect(lines.at(-1)).toContain('remote off');
});
