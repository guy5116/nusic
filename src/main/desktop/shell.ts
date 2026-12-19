// The desktop shell around the windows (phase-5 §5.1): the tray, close-to-tray and start
// minimized, launch at login, the Windows taskbar (thumbnail buttons, progress, jump list) and
// opt-in global shortcuts. Every action goes through the command registry (architecture.md §5).
import { homedir } from 'node:os';
import {
  app,
  globalShortcut,
  Menu,
  nativeImage,
  nativeTheme,
  Tray,
  type BrowserWindow,
  type MenuItemConstructorOptions,
  type NativeImage,
} from 'electron';
import type { CommandId } from '../../shared/commands';
import { t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { profileLabel, type ProfilesView } from '../../shared/profile';
import type { SettingId } from '../../shared/settings';
import type { SettingsStore } from '../settings/store';
import { logger } from '../util/logger';
import { autostartFile, launchCommand, syncAutostart } from './autostart';
import { rasterize, type Glyph } from './icons';

const log = logger('desktop');

export interface NowPlaying {
  trackId: number | null;
  playing: boolean;
  title: string | null;
  artist: string | null;
  /** Seconds. */
  position: number;
  /** Seconds; 0 when unknown. */
  duration: number;
}

/** A tray menu item: a command to run, a label to show, a separator, or a submenu. */
export type TrayItem =
  | { kind: 'label'; label: string }
  | { kind: 'separator' }
  | { kind: 'submenu'; label: string; items: TrayItem[] }
  | {
      kind: 'command';
      label: string;
      id: CommandId;
      args?: Record<string, unknown>;
      enabled: boolean;
      /** A checkbox, for the mini player. */
      checked?: boolean;
      /** One of a submenu's choices, checked when it is the one in use. */
      radio?: boolean;
    };

/**
 * The tray menu for what is playing (pure, so it is tested without a tray). With more than one
 * profile, a Profile submenu switches between them (phase-6 §6.6).
 */
export function trayMenu(
  np: NowPlaying,
  miniOpen: boolean,
  profiles: ProfilesView | null = null,
): TrayItem[] {
  const has = np.trackId !== null;
  const title = np.title ?? t('player.unknownTrack');
  return [
    {
      kind: 'label',
      label: !has
        ? t('player.nothing')
        : np.artist
          ? t('tray.nowPlaying', { title, artist: np.artist })
          : title,
    },
    { kind: 'separator' },
    {
      kind: 'command',
      id: 'playback.toggle',
      label: t(np.playing ? 'player.pause' : 'player.play'),
      enabled: has,
    },
    { kind: 'command', id: 'queue.next', label: t('player.next'), enabled: has },
    { kind: 'command', id: 'queue.previous', label: t('player.previous'), enabled: has },
    { kind: 'separator' },
    { kind: 'command', id: 'window.show', label: t('tray.show'), enabled: true },
    {
      kind: 'command',
      id: 'mini.toggle',
      label: t('cmd.mini.toggle'),
      enabled: true,
      checked: miniOpen,
    },
    ...(profiles && profiles.names.length > 1
      ? [
          {
            kind: 'submenu' as const,
            label: t('tray.profile'),
            items: profiles.names.map((name) => ({
              kind: 'command' as const,
              id: 'profile.switch' as const,
              args: { name },
              label: profileLabel(name),
              enabled: true,
              checked: name === profiles.active,
              radio: true,
            })),
          },
        ]
      : []),
    { kind: 'separator' },
    { kind: 'command', id: 'app.quit', label: t('cmd.app.quit'), enabled: true },
  ];
}

export type StartMode = 'normal' | 'hidden' | 'minimized';

/**
 * How the main window starts: in the tray only if there is one to come back from; otherwise
 * minimized, which Wayland compositors may ignore (ADR-312).
 */
export function startMode(startMinimized: boolean, tray: boolean): StartMode {
  if (!startMinimized) return 'normal';
  return tray ? 'hidden' : 'minimized';
}

// Symbolic glyphs: black for a light panel, white for a dark one (phase-5 §5.1).
const INK = { light: [0, 0, 0], dark: [255, 255, 255] } as const;

function glyphImage(glyph: Glyph, panel: 'light' | 'dark', base: number): NativeImage {
  const img = nativeImage.createEmpty();
  for (const scale of [1, 2]) {
    const size = base * scale;
    img.addRepresentation({
      scaleFactor: scale,
      width: size,
      height: size,
      buffer: rasterize(glyph, size, INK[panel]),
    });
  }
  return img;
}

export interface DesktopDeps {
  settings: SettingsStore;
  run(id: CommandId, origin: 'tray' | 'keybinding', args?: Record<string, unknown>): void;
  nowPlaying(): NowPlaying;
  /** The profiles, for the tray's Profile submenu. */
  profiles(): ProfilesView | null;
  ui(): BrowserWindow | undefined;
  miniOpen(): boolean;
  notify(n: EventPayload<'app.notice'>): void;
  /**
   * Is a tray host up? Null where there always is one (Windows, macOS). On Linux it asks the
   * session bus for a StatusNotifierItem host (ADR-311).
   */
  probeHost: (() => Promise<boolean>) | null;
}

const GLOBAL_KEYS = {
  'keys.globalToggle': 'playback.toggle',
  'keys.globalNext': 'queue.next',
  'keys.globalPrevious': 'queue.previous',
} as const satisfies Partial<Record<SettingId, CommandId>>;

/** Linux: look again for a tray host this often, for a panel that started after Nusic. */
const PROBE_EVERY_MS = 60_000;

export type Desktop = ReturnType<typeof createDesktop>;

export function createDesktop(deps: DesktopDeps) {
  const { settings } = deps;
  let host = deps.probeHost === null;
  let tray: Tray | null = null;
  let started = false;
  let menuKey = '';
  let thumbKey = '';

  const panel = (): 'light' | 'dark' => {
    const p = settings.get('tray.panel');
    if (p === 'auto') return nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    return p === 'darkPanel' ? 'dark' : 'light';
  };

  function makeTray(): void {
    tray?.destroy();
    // A 16 px icon (32 at 2×) is what Windows wants; StatusNotifierItem hosts scale theirs.
    tray = new Tray(glyphImage('mark', panel(), process.platform === 'win32' ? 16 : 22));
    tray.on('click', () => {
      deps.run('window.show', 'tray');
    });
    menuKey = '';
    refresh();
  }

  async function probe(): Promise<void> {
    if (!deps.probeHost) return;
    const was = host;
    host = await deps.probeHost();
    if (host !== was) log.info(host ? 'tray host found' : 'no tray host');
    if (host && !was && started) makeTray();
  }

  function refresh(): void {
    const np = deps.nowPlaying();
    if (tray) {
      const items = trayMenu(np, deps.miniOpen(), deps.profiles());
      const key = JSON.stringify(items);
      if (key !== menuKey) {
        menuKey = key;
        tray.setContextMenu(Menu.buildFromTemplate(items.map(toMenuItem)));
        tray.setToolTip(items[0]?.kind === 'label' ? items[0].label : '');
      }
    }
    taskbar(np);
  }

  function toMenuItem(item: TrayItem): MenuItemConstructorOptions {
    if (item.kind === 'separator') return { type: 'separator' };
    // A track's title or a profile's name is text, not a mnemonic: `&&` shows one `&` (Windows
    // and Linux menus).
    const text = (label: string): string =>
      process.platform === 'darwin' ? label : label.replaceAll('&', '&&');
    if (item.kind === 'label') return { label: text(item.label), enabled: false };
    if (item.kind === 'submenu') return { label: item.label, submenu: item.items.map(toMenuItem) };
    return {
      label: item.radio ? text(item.label) : item.label,
      enabled: item.enabled,
      ...(item.checked === undefined
        ? {}
        : { type: item.radio ? ('radio' as const) : ('checkbox' as const), checked: item.checked }),
      click: () => {
        deps.run(item.id, 'tray', item.args);
      },
    };
  }

  /** Windows: previous / play-pause / next on the thumbnail, and the track's progress. */
  function taskbar(np: NowPlaying): void {
    if (process.platform !== 'win32') return;
    const win = deps.ui();
    if (!win) return;
    const has = np.trackId !== null;
    const key = `${String(win.id)}/${String(has)}/${String(np.playing)}`;
    if (key !== thumbKey) {
      thumbKey = key;
      const button = (glyph: Glyph, tooltip: string, id: CommandId) => ({
        icon: glyphImage(glyph, 'dark', 16),
        tooltip,
        click: () => {
          deps.run(id, 'tray');
        },
      });
      win.setThumbarButtons(
        has
          ? [
              button('previous', t('player.previous'), 'queue.previous'),
              np.playing
                ? button('pause', t('player.pause'), 'playback.toggle')
                : button('play', t('player.play'), 'playback.toggle'),
              button('next', t('player.next'), 'queue.next'),
            ]
          : [],
      );
    }
    win.setProgressBar(has && np.duration > 0 ? Math.min(1, np.position / np.duration) : -1, {
      mode: np.playing ? 'normal' : 'paused',
    });
  }

  function jumpList(): void {
    if (process.platform !== 'win32') return;
    const [program = process.execPath, ...pre] = launchCommandHere();
    const task = (flag: string, title: string) => ({
      program,
      arguments: [...pre.map((a) => `"${a}"`), flag].join(' '),
      title,
      description: title,
      iconPath: process.execPath,
      iconIndex: 0,
    });
    app.setUserTasks([
      task('--toggle', t('cmd.playback.toggle')),
      task('--next', t('cmd.queue.next')),
      task('--prev', t('cmd.queue.previous')),
    ]);
  }

  /** Registers the user's global keys, never media keys (ADR-316). */
  function globalKeys(): void {
    globalShortcut.unregisterAll();
    for (const [setting, command] of Object.entries(GLOBAL_KEYS)) {
      const key = settings.get(setting as keyof typeof GLOBAL_KEYS);
      if (!key) continue;
      let ok = false;
      try {
        ok = globalShortcut.register(key, () => {
          deps.run(command, 'keybinding');
        });
      } catch (e) {
        log.warn('global shortcut failed', e);
      }
      if (!ok)
        deps.notify({ level: 'warning', messageKey: 'notice.tray.globalKey', params: { key } });
    }
  }

  async function launchAtLogin(): Promise<void> {
    const on = settings.get('window.launchAtLogin');
    const command = launchCommandHere();
    try {
      if (process.platform === 'linux') {
        const done = await syncAutostart(autostartFile(process.env, homedir()), on, command);
        if (!done) deps.notify({ level: 'warning', messageKey: 'notice.tray.loginFailed' });
        return;
      }
      const [path = process.execPath, ...args] = command;
      app.setLoginItemSettings({ openAtLogin: on, path, args });
    } catch (e) {
      log.warn('launch at login failed', e);
      deps.notify({ level: 'warning', messageKey: 'notice.tray.loginFailed' });
    }
  }

  function explainNoHost(): void {
    if (settings.get('window.closeToTray') && !host)
      deps.notify({ level: 'warning', messageKey: 'notice.tray.noHost' });
  }

  return {
    /** Before the main window exists: is there a tray host, so it may start hidden? */
    probe,
    startMode: (): StartMode => startMode(settings.get('window.startMinimized'), host),
    /** After `ready`. */
    async start(): Promise<void> {
      started = true;
      if (host) makeTray();
      if (deps.probeHost) setInterval(() => void probe(), PROBE_EVERY_MS).unref();
      explainNoHost();
      nativeTheme.on('updated', () => {
        if (tray && settings.get('tray.panel') === 'auto') makeTray();
      });
      if (process.platform === 'win32') {
        jumpList();
        // The taskbar's progress follows the track between the engine's reports.
        setInterval(() => {
          const np = deps.nowPlaying();
          if (np.playing) taskbar(np);
        }, 1_000).unref();
        deps.ui()?.on('show', () => {
          thumbKey = '';
          refresh();
        });
      }
      globalKeys();
      // Rewrite the entry at launch only while the setting is on (a moved AppImage). Turning it
      // off removes it; a launch with it off touches nothing, so a dev or test run with fresh
      // settings never removes an installed Nusic's entry or login item.
      if (settings.get('window.launchAtLogin')) await launchAtLogin();
    },
    /** Closing the main window hides it to the tray, if there is one and the user wants it. */
    canHide: (): boolean => host && tray !== null && settings.get('window.closeToTray'),
    refresh,
    async settingChanged(id: string): Promise<void> {
      if (id === 'window.closeToTray' && settings.get('window.closeToTray')) {
        await probe();
        explainNoHost();
      }
      if (id === 'tray.panel' && tray) makeTray();
      if (id in GLOBAL_KEYS) globalKeys();
      if (id === 'window.launchAtLogin') await launchAtLogin();
    },
    stop(): void {
      globalShortcut.unregisterAll();
      tray?.destroy();
      tray = null;
    },
  };
}

/** What starts this install (`launchCommand`), for autostart entries and restarts. */
export function launchCommandHere(): string[] {
  return launchCommand({
    platform: process.platform,
    env: process.env,
    execPath: process.execPath,
    packaged: app.isPackaged,
    appPath: app.getAppPath(),
  });
}
