import { join } from 'node:path';
import { app, BrowserWindow } from 'electron';
import { APP_NAME, READY_SENTINEL } from '../shared/constants';

// Milestone 0.1 placeholder; the hardened shell arrives in 0.2.
void app.whenReady().then(() => {
  const win = new BrowserWindow({
    title: APP_NAME,
    width: 1280,
    height: 800,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: join(import.meta.dirname, '../preload/ui.cjs'),
    },
  });
  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (!app.isPackaged && devUrl) void win.loadURL(`${devUrl}/renderer/index.html`);
  else void win.loadFile(join(import.meta.dirname, '../renderer/renderer/index.html'));
  if (process.argv.includes('--smoke-test')) {
    win.webContents.once('did-finish-load', () => {
      process.stdout.write(`${READY_SENTINEL}\n`);
      app.exit(0);
    });
  }
});

app.on('window-all-closed', () => {
  app.quit();
});
