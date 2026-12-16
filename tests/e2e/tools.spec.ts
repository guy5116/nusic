// Download tools (phase-2 §2.1): nothing downloads without consent in a native dialog, offline
// refuses before asking, and Diagnostics lists each tool. No test here reaches the network:
// net.request is replaced so any attempt is recorded and fails.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { launch, uiWindow } from './launch';

interface Seen {
  requests: string[];
  dialogs: { message: string; detail: string }[];
}

let app: ElectronApplication;
let ui: Page;

test.beforeEach(async () => {
  app = await launch();
  await app.evaluate(({ dialog, net }) => {
    const seen: Seen = { requests: [], dialogs: [] };
    (globalThis as { seen?: Seen }).seen = seen;
    net.request = (opts) => {
      seen.requests.push(typeof opts === 'string' ? opts : String(opts.url));
      throw new Error('no network in tests');
    };
    dialog.showMessageBox = (...args: unknown[]) => {
      const o = args.at(-1) as { message: string; detail: string };
      seen.dialogs.push({ message: o.message, detail: o.detail });
      return Promise.resolve({ response: 1, checkboxChecked: false }); // Cancel
    };
  });
  ui = await uiWindow(app);
});

test.afterEach(async () => {
  await app.close();
});

const seen = (): Promise<Seen> =>
  app.evaluate(() => (globalThis as unknown as { seen: Seen }).seen);

test('the Tools page explains each tool, and declining the install downloads nothing', async () => {
  await ui.evaluate(() => {
    window.location.hash = '#/tools';
  });
  await expect(ui.getByRole('heading', { level: 1 })).toHaveText('Download tools');
  const ytdlp = ui.getByTestId('tool-yt-dlp');
  await expect(ytdlp).toContainText('github.com/yt-dlp/yt-dlp, stable releases');
  await expect(ytdlp).toContainText('Unlicense');
  await expect(ui.getByTestId('tool-deno')).toContainText('MIT');
  await expect(ui.getByTestId('tool-ffmpeg')).toContainText('GPL-3.0-or-later');
  await expect(ui.getByTestId('tools-largest')).toContainText('is the largest download');
  await expect(ui.getByText('Signatures are not checked.')).toBeVisible();

  await ytdlp.getByRole('button', { name: 'Install' }).click();
  await expect.poll(async () => (await seen()).dialogs.length).toBe(1);
  const [asked] = (await seen()).dialogs;
  expect(asked?.message).toBe('Install yt-dlp?');
  expect(asked?.detail).toContain('Source: github.com/yt-dlp/yt-dlp');
  expect(asked?.detail).toContain('SHA-256');
  // Update and reinstall on a tool that isn't installed are a first install: they ask too.
  for (const id of ['tools.update', 'tools.reinstall'] as const) {
    await ui.evaluate(
      (cmd) =>
        window.nusic.commands.dispatch({ id: cmd, args: { tool: 'deno' }, origin: 'palette' }),
      id,
    );
  }
  expect((await seen()).dialogs.map((d) => d.message)).toEqual([
    'Install yt-dlp?',
    'Install Deno?',
    'Install Deno?',
  ]);
  expect((await seen()).requests).toEqual([]);
  const status = await ui.evaluate(() => window.nusic.tools.status({}));
  expect(status.ok && status.value.tools.every((x) => x.managed === null)).toBe(true);
});

test('offline mode refuses an install before asking', async () => {
  await ui.evaluate(() => window.nusic.settings.set({ id: 'network.offline', value: true }));
  const r = await ui.evaluate(() =>
    window.nusic.commands.dispatch({
      id: 'tools.install',
      args: { tool: 'deno' },
      origin: 'menu',
    }),
  );
  expect(r.ok ? null : r.error.code).toBe('NET_OFFLINE');
  expect(await seen()).toEqual({ requests: [], dialogs: [] });
});

test('tool paths stay in main: the hidden setting is neither listed nor settable', async () => {
  const all = await ui.evaluate(() => window.nusic.settings.getAll({}));
  expect(all.ok && 'tools.paths' in all.value).toBe(false);
  expect(all.ok && all.value['tools.ytdlpChannel']).toBe('stable');
  const set = await ui.evaluate(() =>
    window.nusic.settings.set({ id: 'tools.paths', value: { 'yt-dlp': '/tmp/evil' } }),
  );
  expect(set.ok).toBe(false);
});

test('Diagnostics lists each tool with its location and origin', async () => {
  await ui.evaluate(() => {
    window.location.hash = '#/diagnostics';
  });
  const section = ui.getByTestId('diagnostics-tools');
  await expect(section.getByRole('heading', { name: 'Download tools' })).toBeVisible();
  // Each binary shows what discovery found: its display path, version and origin, or none.
  const status = await ui.evaluate(() => window.nusic.tools.status({}));
  if (!status.ok) throw new Error('no tool status');
  const origin = { managed: 'Installed here', configured: 'A file you chose', path: 'Your system' };
  for (const b of status.value.tools.flatMap((x) => x.binaries)) {
    const row = section.getByTestId(`tool-binary-${b.binary}`);
    if (b.found) {
      await expect(row).toContainText(b.found.path);
      await expect(row).toContainText(`${b.found.version} · ${origin[b.found.origin]}`);
      expect(b.found.path.startsWith('/home/')).toBe(false); // home is shown as ~
    } else {
      await expect(row).toContainText('Not installed');
    }
  }
  await expect(section.getByText('Signatures are not checked.')).toBeVisible();
});
