// Minimal Electron main for the S6 harness: one hardened window, served from a custom
// scheme with the UI window's production CSP (security.md §2).
import { app, BrowserWindow, protocol } from 'electron';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';

const root = join(import.meta.dirname, 'out/renderer');
const CSP =
  "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

app.commandLine.appendSwitch('js-flags', '--expose-gc');
if (process.env.S6_USER_DATA) app.setPath('userData', process.env.S6_USER_DATA);
protocol.registerSchemesAsPrivileged([
  { scheme: 's6', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

app.whenReady().then(() => {
  protocol.handle('s6', async (req) => {
    const file = normalize(join(root, decodeURIComponent(new URL(req.url).pathname)));
    if (!file.startsWith(root)) return new Response('', { status: 404 });
    try {
      return new Response(await readFile(file), {
        headers: {
          'content-type': MIME[extname(file)] ?? 'application/octet-stream',
          'content-security-policy': CSP,
        },
      });
    } catch {
      return new Response('', { status: 404 });
    }
  });
  const win = new BrowserWindow({
    width: Number(process.env.S6_W ?? 1280),
    height: Number(process.env.S6_H ?? 820),
    backgroundColor: '#130e0b',
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
  void win.loadURL(`s6://app/index.html${process.env.S6_QUERY ?? ''}`);
});
app.on('window-all-closed', () => app.quit());
