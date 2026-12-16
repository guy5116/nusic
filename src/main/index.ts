// Lifecycle, single-instance lock, argv → commands (architecture.md §1, §5).
import { join } from 'node:path';
import {
  app,
  MessageChannelMain,
  protocol,
  session,
  type BrowserWindow,
  type Session,
} from 'electron';
import {
  APP_ID,
  APP_NAME,
  READY_SENTINEL,
  SCHEME_APP,
  SCHEME_DEEPLINK,
  SCHEME_MEDIA,
  SCHEME_VIZ,
} from '../shared/constants';
import { DEV_STYLE_NONCE } from '../shared/dev';
import { EVENT_CHANNEL, PORT_CHANNEL } from '../shared/ipc/contract';
import { ok } from '../shared/result';
import type { WindowKind } from '../shared/windows';
import { parseArgv, type CliAction } from './cli';
import { dispatch, onMainCommand, setDispatchTransport } from './commands/dispatcher';
import { fixtureResolver } from './dev-fixtures';
import { FLAVOR } from './flavor';
import { emit, registerIpc } from './ipc/router';
import { createAppProtocolHandler } from './security/app-protocol';
import { cspFor, kindForPath } from './security/csp';
import { installNavigationGuards, installPermissionHandlers } from './security/guards';
import { createMediaProtocolHandler, type MediaResolver } from './security/media-protocol';
import { allowedOrigins, devServerUrl } from './security/origins';
import { jsonFileBackend, memoryBackend, SettingsStore } from './settings/store';
import { logger } from './util/logger';
import { createEngineWindow, createUiWindow } from './windows/create';
import { getWindow } from './windows/registry';

const log = logger('main');

// Tests and screenshots get a throwaway profile; release builds never honor this.
if (FLAVOR !== 'release' && process.env.NUSIC_USER_DATA)
  app.setPath('userData', process.env.NUSIC_USER_DATA);

protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME_APP, privileges: { standard: true, secure: true, supportFetchAPI: true } },
  {
    scheme: SCHEME_MEDIA,
    privileges: {
      standard: true,
      secure: true,
      stream: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
  { scheme: SCHEME_VIZ, privileges: { standard: true, secure: true } },
]);
app.enableSandbox();
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);

const smokeTest = process.argv.includes('--smoke-test');
const ready = new Set<WindowKind>();
const pending: Record<'ui' | 'engine', { id: string; args: unknown }[]> = { ui: [], engine: [] };
let settings: SettingsStore;
let quitting = false;

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', (_e, argv) => {
    void runActions(parseArgv(argv));
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app
    .whenReady()
    .then(start)
    .catch((e: unknown) => {
      log.error('startup failed', e);
      app.exit(1);
    });
}

async function start(): Promise<void> {
  installNavigationGuards();
  installPermissionHandlers(session.defaultSession);
  const dev = devServerUrl();
  if (dev) installDevCsp(session.defaultSession, new URL(dev).origin);

  protocol.handle(SCHEME_APP, createAppProtocolHandler(join(import.meta.dirname, '../renderer')));
  protocol.handle(SCHEME_MEDIA, createMediaProtocolHandler(mediaResolver(), allowedOrigins));
  if (app.isPackaged && process.platform === 'win32') {
    // Everything after `--` is data, never flags (security.md threat 10).
    app.setAsDefaultProtocolClient(SCHEME_DEEPLINK, process.execPath, ['--']);
  }

  const userData = app.getPath('userData');
  settings = new SettingsStore(
    {
      app: jsonFileBackend(join(userData, 'settings.json')),
      profile: jsonFileBackend(join(userData, 'profiles', 'Default.json')),
      library: memoryBackend(),
      device: memoryBackend(),
    },
    (id, value) => {
      emit('settings.changed', { id, value });
    },
  );
  await settings.load();

  registerIpc({
    'app.info': () =>
      ok({
        name: APP_NAME,
        version: app.getVersion(),
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        node: process.versions.node,
        platform: process.platform,
        flavor: FLAVOR,
      }),
    'commands.dispatch': (input) => dispatch(input.id, input.args, input.origin),
    'settings.getAll': () => ok(settings.getAll()),
    'settings.set': (input) => settings.set(input.id, input.value),
    'settings.reset': (input) => settings.reset(input.id),
  });

  setDispatchTransport({ forward, showUi });
  onMainCommand('window.show', async () => {
    await showUi();
  });
  onMainCommand('window.minimize', () => getWindow('ui')?.minimize());
  onMainCommand('window.toggleMaximize', () => {
    const ui = getWindow('ui');
    if (ui) {
      if (ui.isMaximized()) ui.unmaximize();
      else ui.maximize();
    }
  });
  onMainCommand('window.close', () => getWindow('ui')?.close());
  onMainCommand('app.quit', () => {
    app.quit();
  });

  if (smokeTest) {
    setTimeout(() => {
      process.stderr.write('smoke test: windows did not load within 30 s\n');
      app.exit(1);
    }, 30_000).unref();
  }

  track('engine', createEngineWindow());
  openUi();
  await whenReady('ui');
  await runActions(parseArgv(process.argv));
}

function openUi(): BrowserWindow {
  const ui = createUiWindow(settings.get('window.titlebar'));
  track('ui', ui);
  ui.on('closed', () => {
    // Close-to-tray arrives in Phase 5; until then closing the main window quits.
    if (!quitting) app.quit();
  });
  return ui;
}

function track(kind: 'ui' | 'engine', win: BrowserWindow): void {
  const wc = win.webContents;
  wc.on('did-start-loading', () => ready.delete(kind));
  wc.on('did-finish-load', () => {
    ready.add(kind);
    for (const c of pending[kind].splice(0)) wc.send(EVENT_CHANNEL, 'commands.run', c);
    brokerEnginePort();
    if (smokeTest && ready.has('ui') && ready.has('engine')) {
      process.stdout.write(`${READY_SENTINEL}\n`);
      app.exit(0);
    }
  });
  wc.on('did-fail-load', (_e, code, description, _url, isMainFrame) => {
    if (!isMainFrame) return;
    log.error('window failed to load', kind, code, description);
    if (smokeTest) app.exit(1);
  });
}

/** Engine ↔ UI talk over a MessagePort pair brokered by main (architecture.md §4). */
function brokerEnginePort(): void {
  const ui = getWindow('ui');
  const engine = getWindow('engine');
  if (!ui || !engine || !ready.has('ui') || !ready.has('engine')) return;
  const { port1, port2 } = new MessageChannelMain();
  engine.webContents.postMessage(PORT_CHANNEL, { peer: 'ui' }, [port1]);
  ui.webContents.postMessage(PORT_CHANNEL, { peer: 'engine' }, [port2]);
}

function forward(target: 'engine' | 'ui', id: string, args: unknown): boolean {
  const win = getWindow(target);
  if (!win) return false;
  if (ready.has(target)) win.webContents.send(EVENT_CHANNEL, 'commands.run', { id, args });
  else pending[target].push({ id, args });
  return true;
}

function whenReady(kind: WindowKind): Promise<void> {
  if (ready.has(kind)) return Promise.resolve();
  const win = getWindow(kind);
  if (!win) return Promise.resolve();
  return new Promise((resolve) => {
    win.webContents.once('did-finish-load', () => {
      resolve();
    });
  });
}

async function showUi(): Promise<boolean> {
  const ui = getWindow('ui') ?? openUi();
  if (ui.isMinimized()) ui.restore();
  ui.show();
  ui.focus();
  await whenReady('ui');
  return true;
}

async function runActions(actions: CliAction[]): Promise<void> {
  for (const a of actions) {
    const r = await dispatch(a.id, a.args, a.origin);
    if (!r.ok) log.warn('argv command refused', a.id, r.error.code);
  }
  if (actions.length === 0 && ready.has('ui')) await showUi();
}

function mediaResolver(): MediaResolver {
  const fixtures = process.env.NUSIC_FIXTURE_DIR;
  if (FLAVOR !== 'release' && fixtures) return fixtureResolver(fixtures);
  return () => null;
}

function installDevCsp(ses: Session, origin: string): void {
  ses.webRequest.onHeadersReceived({ urls: [`${origin}/*`] }, (details, callback) => {
    const kind = kindForPath(new URL(details.url).pathname);
    callback({
      responseHeaders: {
        ...details.responseHeaders,
        'Content-Security-Policy': [cspFor(kind, { origin, styleNonce: DEV_STYLE_NONCE })],
      },
    });
  });
}
