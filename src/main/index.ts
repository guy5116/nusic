// Lifecycle, single-instance lock, argv → commands (architecture.md §1, §5).
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { readFile, realpath } from 'node:fs/promises';
import { availableParallelism, networkInterfaces, release as osRelease } from 'node:os';
import { basename, extname, join } from 'node:path';
import {
  app,
  clipboard,
  dialog,
  BrowserWindow,
  Menu,
  MessageChannelMain,
  powerMonitor,
  protocol,
  safeStorage,
  session,
  shell as osShell,
  utilityProcess,
  type MessageBoxSyncOptions,
  type Session,
} from 'electron';
import {
  APP_ID,
  APP_NAME,
  APP_SLUG,
  BACKUP_EXT,
  DISCORD_APP_ID,
  DEFAULT_MANAGED_DIR_NAME,
  READY_SENTINEL,
  SCHEME_APP,
  SCHEME_MEDIA,
  SCHEME_VIZ,
  PROFILE_EXT,
  THEME_PACK_EXT,
  CLASSIC_SKIN_EXT,
} from '../shared/constants';
import { DEV_STYLE_NONCE } from '../shared/dev';
import { i18n, t } from '../shared/i18n';
import { STRINGS_NS } from '../remote-web/api';
import { ALBUM_SORTS } from '../shared/library';
import { IMPORT_EXTENSIONS } from '../shared/playlist-import';
import {
  ACTIVITY_SHOWN,
  EVENT_CHANNEL,
  NoticesSchema,
  PORT_CHANNEL,
  type EventPayload,
} from '../shared/ipc/contract';
import {
  integrationStates,
  LastUsedSchema,
  NETWORK_SERVICES,
  type IntegrationId,
} from '../shared/integrations';
import { LOCK_BEAT_MS, LOCK_STALE_MS, MANIFEST_EXT } from '../shared/portability';
import { DEFAULT_PROFILE, profileLabel, type ProfilesView } from '../shared/profile';
import { err, ok, type Result } from '../shared/result';
import { settingById } from '../shared/settings';
import { guessMap, PALETTE_ROLES } from '../shared/theme/desktop';
import { DEFAULT_THEME } from '../shared/theme/theme';
import type { UserCss } from '../shared/theme/css';
import type { Chrome, WindowKind } from '../shared/windows';
import { createAnalyzer } from './analysis/analyzer';
import { applyRestore, PREVIOUS_DIR } from './backup/archive';
import { createBackups } from './backup/service';
import { resolveMode, trackGainDb } from './analysis/gain';
import { ANALYSIS_GAP_MS, createAnalysis, type AnalysisQueue } from './analysis/service';
import { createWaveforms } from './analysis/waveform';
import {
  clipboardLink,
  parseArgv,
  raisesWindow,
  relaunchArgs,
  sentArgv,
  wantsSafeMode,
  wantsStatus,
  type CliAction,
} from './cli';
import { handleDrop } from './drops';
import { dispatch, onMainCommand, setDispatchTransport } from './commands/dispatcher';
import {
  APP_SCHEMA_VERSION,
  backupDaily,
  listBackups,
  MIN_APP_VERSION,
  openDatabase,
  type Opened,
} from './db/database';
import { readsFor } from './db/reader';
import { playbackInfo, titleIsFileName, trackSummaries } from './db/summaries';
import { createDesktop, launchCommandHere, type Desktop, type NowPlaying } from './desktop/shell';
import { fakeUpdate, fixtureResolver } from './dev-fixtures';
import { APP_VERSION, FLAVOR } from './flavor';
import { emit, registerIpc } from './ipc/router';
import { createChildJob, createParser } from './import/parser';
import { createReview } from './import/review';
import { createLinked } from './import/linked';
import { createImports } from './import/sessions';
import { coverFile } from './library/covers';
import { createListening } from './library/listening';
import { createPlaylists, seedBuiltins } from './library/playlist-service';
import { saveRewindCards } from './library/rewind';
import { Search } from './library/search';
import {
  bindPortableRoot,
  heartbeat,
  preparePortable,
  releaseLock,
  registerPortableCommands,
  thisRun,
  type PortableOpen,
} from './library/portable';
import { Roots } from './library/roots';
import { isNetworkPath } from './library/watch';
import { createWatchFolders, HandledSchema, readTagsWith } from './library/watch-folders';
import { createDeviceSync } from './export/device';
import { createManifests } from './export/manifest';
import { createLibrary, displayPath, type Library } from './library/service';
import { LibraryRepo } from './library/repo';
import { createProber } from './doctor/prober';
import { createDoctor } from './doctor/service';
import { createNetClient } from './net/client';
import { electronTransport } from './net/electron-transport';
import { desktopNotify, sessionBusPath, statusNotifierHost } from './net/dbus';
import { ipcPaths, presenceFor } from './net/discord';
import {
  createIntegrations,
  notificationArt,
  serviceText,
  systemNotifier,
  type Playing,
} from './integrations/integrations';
import { nowPlayingWriter } from './integrations/now-playing-file';
import { lastContact, netActivity, netLogWriter } from './net/net-log';
import type { PageFile } from './net/remote-server';
import {
  createRemote,
  ipv4Interfaces,
  loadPage,
  registerRemoteCommands,
  type Remote,
} from './remote/service';
import { screenUrl } from './net/screen';
import { createAppProtocolHandler } from './security/app-protocol';
import { createVizProtocolHandler } from './security/viz-protocol';
import { cspFor, kindForPath } from './security/csp';
import {
  installNavigationGuards,
  installPermissionHandlers,
  onOpenExternalFailed,
  openExternalSafe,
  refuseWindowNetwork,
} from './security/guards';
import {
  createMediaProtocolHandler,
  type MediaResolver,
  type MediaTarget,
} from './security/media-protocol';
import { allowedOrigins, devServerUrl } from './security/origins';
import { mediaCommand, mediaOrigin } from './player/media-session';
import { createFallback, type Fallback } from './player/fallback';
import { DeckMemoSchema, Player, registerPlayerCommands, ResumeSchema } from './player/player';
import { QueueStateSchema } from './player/queue';
import { jsonFile } from './player/session';
import {
  CRASHES_BEFORE_SAFE_MODE,
  installFatalHandlers,
  launchGuard,
  watchEngine,
  watchUi,
} from './recovery';
import { settleOnboarding } from './onboarding';
import { STATUS_FILE, StatusFileSchema, statusLine, statusWriter } from './status';
import { linuxPasswordStore, SecretStore } from './secrets';
import { createDownloads } from './downloads/service';
import { diagnosticsReport } from './downloads/report';
import { createMusicBrainz } from './downloads/musicbrainz';
import { registerUndo, UndoLog } from './library/undo';
import { createRemoval, type Question } from './library/removal';
import { createAcoustid } from './tags/acoustid';
import { createTagEditor } from './tags/editor';
import { createLrclib } from './lyrics/lrclib';
import { createLyrics } from './lyrics/service';
import { createScrobbler, type Scrobbler } from './scrobble/service';
import { createSources } from './sources/service';
import { createHistory, type History } from './history/service';
import { HistoryFileSchema } from '../shared/history';
import { createSpotify } from './spotify/service';
import { LyricsStore } from './lyrics/store';
import { createTaglibTagWriter } from './tags/taglib-tag-writer';
import { deviceSettingsBackend, librarySettingsBackend } from './settings/db-backends';
import { createOutput, type Output } from './output/output';
import { DEFAULT_KEY } from '../shared/output';
import { createProfiles, launchProfile, profileFile, type Profiles } from './settings/profiles';
import { jsonFileBackend, SettingsStore } from './settings/store';
import {
  createCoverPalettes,
  createDesktopPalette,
  type DesktopPaletteSync,
} from './themes/dynamic';
import { createThemes, type Themes, type UserTheme } from './themes/store';
import { hasSkin, importSkin, pruneSkins, skinFile } from './skins';
import { createUserCss, NO_USER_CSS, type WatchedFile } from './themes/watched';
import { createTools } from './tools/app';
import type { ToolManager } from './tools/manager';
import { rotatingFileSink } from './util/log-file';
import { addLogSink, logger, recentProblems } from './util/logger';
import { createInstaller } from './update-installer';
import { createUpdates, installKind, installs, UpdatesFileSchema } from './updates';
import { isInside } from './util/paths';
import { backdropsHere, chromeOf } from './windows/chrome';
import {
  createEngineWindow,
  createMiniWindow,
  createUiWindow,
  miniSize,
  tasksWindow,
} from './windows/create';
import { registerLayoutCommands } from './commands/layout';
import { getWindow } from './windows/registry';
import {
  answered,
  coverDecoded,
  coverSwatches,
  decodeCover,
  drawRewind,
  squareArt,
} from './windows/tasks';

// Node loads `performance` and fetch's undici lazily. If Electron's protocol plumbing touches
// Request/Response first, undici can load while `performance` is still undefined, and every
// nusic-app page fails with ERR_UNEXPECTED ("reading 'markResourceTiming'"; seen three times on
// Ubuntu CI's packaged build). Loading `performance` first fixes the order.
performance.now();

const log = logger('main');

// Tests and screenshots get a throwaway profile; release builds never honor this.
if (FLAVOR !== 'release' && process.env.NUSIC_USER_DATA)
  app.setPath('userData', process.env.NUSIC_USER_DATA);
// Startup's native questions (a portable library's stale lock, ADR-546) come before a test can
// stub dialogs: test builds may answer them in order with NUSIC_TEST_STARTUP_ANSWERS (button
// indices, then Cancel), keeping each question in `globalThis.startupAsked` for the test to read.
const startupAnswers = FLAVOR !== 'release' ? process.env.NUSIC_TEST_STARTUP_ANSWERS : undefined;
if (startupAnswers !== undefined) {
  const answers = startupAnswers.split(',').map(Number);
  const asked: MessageBoxSyncOptions[] = [];
  Object.assign(globalThis, { startupAsked: asked });
  dialog.showMessageBoxSync = (...args: unknown[]): number => {
    const o = args.at(-1) as MessageBoxSyncOptions;
    asked.push(o);
    return answers.shift() ?? o.cancelId ?? 0;
  };
  // An error box waits for a click no test can give before a window exists: it is printed.
  dialog.showErrorBox = (title, content) => {
    process.stderr.write(`error box: ${title}: ${content}\n`);
  };
}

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
  // supportFetchAPI lets the classic-skin frame fetch its own skin file (ADR-495); the Milkdrop
  // frame's CSP still allows it no fetch at all.
  { scheme: SCHEME_VIZ, privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);
// Read before enableSandbox, which removes the switch from what `hasSwitch` sees but not its
// effect: the zygote has already started without the namespace sandbox (ADR-583).
const sandboxSwitchedOff = app.commandLine.hasSwitch('no-sandbox');
app.enableSandbox();
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId(APP_ID);
if (process.platform === 'linux') {
  // Bare compositors otherwise get basic_text "encryption" (platform-notes.md §Secrets, ADR-024).
  const store = linuxPasswordStore(process.env, app.commandLine.hasSwitch('password-store'));
  if (store) app.commandLine.appendSwitch('password-store', store);
}
addLogSink(rotatingFileSink(join(app.getPath('userData'), 'logs')));
installFatalHandlers();

const smokeTest = process.argv.includes('--smoke-test');
const ready = new Set<WindowKind>();
const pending: Record<'ui' | 'engine', { id: string; args: unknown }[]> = { ui: [], engine: [] };
/** An engine crashed and its successor is coming (ADR-584). */
let engineDue = false;
/** Windows is ending the session (ADR-585): quit, but start no installer it may cut off. */
let sessionEnding = false;
let settings: SettingsStore;
let secrets: SecretStore;
let database: Opened;
let player: Player;
let library: Library | undefined;
let tools: ToolManager;
let desktop: Desktop | undefined;
let profiles: Profiles | undefined;
let quitting = false;
const notices: EventPayload<'app.notice'>[] = [];
/** Links that arrived by deep link or command line; a download of one asks natively first. */
const outsideUrls = new Set<string>();
let downloadsSetting = (_id: string): void => undefined;
/** Preview thumbnails for `nusic-media://thumb/…` (phase-2 §2.5), once downloads exist. */
let downloadsThumb = (_id: string): MediaTarget | null => null;
/** Find music's preview clips for `nusic-media://preview/…` (phase-2 §2.6). */
let downloadsClip = (_token: string): MediaTarget | null => null;
/** Spectrograms the Doctor drew, for `nusic-media://spectrum/…` (phase-4 §4.8). */
let doctorSpectrum = (_id: string): MediaTarget | null => null;
/** User themes (phase-6 §6.2); their pack images are `nusic-media://theme/<id>/<slot>`. */
let themes: Themes | undefined;
let desktopPalette: DesktopPaletteSync | undefined;
/** The user's stylesheet (phase-6 §6.4): main reads the file, windows get its checked text. */
let userCss: WatchedFile<UserCss> | undefined;
/**
 * Safe mode (phase-6 §6.4, ADR-412): `--safe-mode`, or chosen after launch crashes in a row. The
 * default theme, no theme or user stylesheet, integrations off.
 */
let safeMode = wantsSafeMode(process.argv);
/** How long the first window listens for Shift after it loads (ADR-414); later windows don't. */
const SHIFT_WINDOW_MS = 3_000;
let shiftHeard = false;
/** A launch has finished starting once its window has been up this long (ADR-413). */
const LAUNCH_SETTLED_MS = 10_000;
let analysisSetting = (_id: string): void => undefined;
/** Loudness analysis (phase-4 §4.2); created with the library. */
let analysis: AnalysisQueue | undefined;
/** Imported listening history (phase-3 §3.7); unmatched plays look for songs as they arrive. */
let history: History | undefined;
/** The tool manager has looked for ffmpeg; analysis waits until then. */
let toolsUp = false;
/**
 * Settings that change how tracks join or how loud they play: main tells the engine what
 * follows, and the playing track's gain, again.
 */
const PLAYBACK_SETTINGS = new Set([
  'playback.crossfadeSeconds',
  'playback.gapless',
  'playback.skipSilence',
  'playback.normalization',
  'playback.targetLufs',
]);
/** EQ and output devices (phase-4 §4.3); created with the settings. */
let output: Output;
/** Formats Chromium can't decode play from a transcode (phase-4 §4.4); created with the tools. */
let fallback: Fallback | undefined;
/** ffmpeg can't run, so those formats can't play: they are listed as unsupported. */
let ffmpegMissing = false;
/** Scrobbling (phase-4 §4.9); made once the net client exists. */
let scrobbler: Scrobbler | undefined;
/** Discord, notifications and the now-playing file (phase-5 §5.6); made with the tray. */
let integrationsSetting = (_id: string): void => undefined;
/** The LAN remote (phase-5 §5.5); told when what it shows may have changed. */
let remote: Remote | undefined;

// `--status` only asks (ADR-332): it prints what the running Nusic plays, or that none runs, and
// exits. It never starts Nusic or raises its window.
const statusOnly = wantsStatus(process.argv);
const statusPath = join(app.getPath('userData'), STATUS_FILE);
// The arguments go along as sent: the `argv` Chromium forwards has its switches moved ahead of
// their values (ADR-330).
if (sandboxSwitchedOff) {
  refuseWithoutSandbox();
} else if (!app.requestSingleInstanceLock({ argv: process.argv })) {
  if (statusOnly) printStatus(true);
  else app.quit();
} else if (statusOnly) {
  // Held only by accident: a real launch in the meantime must start, not hand over to this.
  app.releaseSingleInstanceLock();
  printStatus(false);
} else {
  // Until this run writes its own, nothing plays: never a status left by the last run.
  rmSync(statusPath, { force: true });
  app.on('second-instance', (_e, forwarded, cwd, data) => {
    const argv = sentArgv(data) ?? forwarded;
    // A second launch with nothing to do raises the window, even from the tray (phase-5 §5.1).
    void runActions(parseArgv(argv, cwd), raisesWindow(argv));
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  // What played stays on disk only while Nusic runs (ADR-332).
  app.on('will-quit', () => {
    rmSync(statusPath, { force: true });
  });
  app
    .whenReady()
    .then(start)
    .catch((e: unknown) => {
      log.error('startup failed', e);
      app.exit(1);
    });
}

/**
 * Chromium's sandbox is switched off (security.md §2, ADR-583): every renderer, the Milkdrop and
 * skin frames and the parsing utilities would run with the user's full rights. The AppImage's
 * AppRun adds `--no-sandbox` itself wherever `unshare -Ur` fails, so this is the only place that
 * notices. Nusic says why, natively, and quits.
 */
function refuseWithoutSandbox(): void {
  log.error('refusing to start: the Chromium sandbox is switched off (--no-sandbox)');
  void app.whenReady().then(() => {
    dialog.showErrorBox(
      t('dialog.noSandbox.title'),
      t(process.platform === 'linux' ? 'dialog.noSandbox.linux' : 'dialog.noSandbox.message'),
    );
    app.exit(1);
  });
}

function printStatus(running: boolean): void {
  let file: unknown = null;
  try {
    if (running) file = JSON.parse(readFileSync(statusPath, 'utf8'));
  } catch {
    // Not written yet: nothing plays.
  }
  process.stdout.write(`${statusLine(running, file, Date.now())}\n`, () => {
    app.exit(0);
  });
}

/** This run, as a portable library's lock names it. */
const me = thisRun();

interface LibraryPlace {
  dbFile: string;
  backupsDir: string;
  coversDir: string;
  portable: PortableOpen | null;
}

/**
 * Where the library is (ADR-342): the profile's, unless `library.portablePath` names a portable
 * one. A portable library that can't be opened now (not plugged in, open on another computer)
 * asks: try again, use the profile's library instead, or quit (null).
 */
async function libraryPlace(
  userData: string,
  appSettings: ReturnType<typeof jsonFileBackend>,
): Promise<LibraryPlace | null> {
  const local = {
    dbFile: join(userData, 'library.sqlite'),
    backupsDir: join(userData, 'backups'),
    coversDir: join(userData, 'covers'),
    portable: null,
  };
  for (;;) {
    const values = await appSettings.load();
    const folder = values['library.portablePath'];
    if (typeof folder !== 'string' || folder === '') return local;
    const r = await preparePortable(folder, {
      me,
      now: Date.now(),
      snapshotDir: join(userData, 'portable-copy'),
      isNetwork: isNetworkPath,
      takeOver: (lock) =>
        Promise.resolve(
          dialog.showMessageBoxSync({
            type: 'warning',
            message: t('dialog.portableStale.title'),
            // A damaged lock has no heartbeat; one this computer left behind may be recent.
            detail: t(
              lock.heartbeat === 0
                ? 'dialog.portableStale.damaged'
                : Date.now() - lock.heartbeat < LOCK_STALE_MS
                  ? 'dialog.portableStale.leftHere'
                  : 'dialog.portableStale.detail',
              {
                host: lock.host || t('dialog.portableStale.unknownHost'),
                minutes: Math.round((Date.now() - lock.heartbeat) / 60_000),
              },
            ),
            buttons: [t('dialog.portableStale.yes'), t('dialog.cancel')],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
          }) === 0,
        ),
    });
    if (r.ok) return { ...r.value, portable: r.value };
    const choice = dialog.showMessageBoxSync({
      type: 'warning',
      message: t('dialog.portable.title'),
      detail: t(r.error.messageKey, {
        folder: displayPath(folder),
        host: r.error.detail || t('dialog.portableStale.unknownHost'),
      }),
      buttons: [
        t('dialog.portable.retry'),
        t('dialog.portable.useLocal'),
        t('dialog.portable.quit'),
      ],
      defaultId: 0,
      cancelId: 2,
      noLink: true,
    });
    if (choice === 1) {
      await appSettings.save({ ...values, 'library.portablePath': '' });
      return local;
    }
    if (choice === 2) return null;
  }
}

async function start(): Promise<void> {
  log.info(`starting ${APP_NAME} ${APP_VERSION} (${FLAVOR})`);
  // No default menu (ADR-448): its accelerators (reload, developer tools, F11 full screen, zoom,
  // close) bypassed the keymap, and the system title bar showed its menu bar. macOS keeps the app
  // and Edit menus, which text fields need for copy and paste there.
  Menu.setApplicationMenu(
    process.platform === 'darwin'
      ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }])
      : null,
  );
  // Launch crashes in a row (architecture.md §10): the third offers safe mode, before any window.
  // A smoke test exits as soon as it is up, so it isn't counted.
  const launches = smokeTest
    ? { crashed: 0, finished: () => undefined }
    : launchGuard(join(app.getPath('userData'), 'launches.json'));
  app.on('will-quit', () => {
    launches.finished();
  });
  if (!safeMode && launches.crashed >= CRASHES_BEFORE_SAFE_MODE)
    safeMode = await offerSafeMode(launches.crashed);
  if (safeMode) log.warn('safe mode: default theme, no stylesheets, integrations off');
  installNavigationGuards();
  onOpenExternalFailed(() => {
    notify({ level: 'warning', messageKey: 'notice.openLinkFailed' });
  });
  installPermissionHandlers(session.defaultSession);
  const dev = devServerUrl();
  if (dev) installDevCsp(session.defaultSession, new URL(dev).origin);
  await refuseWindowNetwork(session.defaultSession, dev ? new URL(dev).host : undefined);

  protocol.handle(SCHEME_APP, createAppProtocolHandler(join(import.meta.dirname, '../renderer')));
  protocol.handle(SCHEME_MEDIA, createMediaProtocolHandler(mediaResolver(), allowedOrigins));
  protocol.handle(
    SCHEME_VIZ,
    createVizProtocolHandler(join(import.meta.dirname, '../renderer'), allowedOrigins, (id) =>
      skinFile(skinsDir(), id),
    ),
  );

  const userData = app.getPath('userData');
  const appSettings = jsonFileBackend(join(userData, 'settings.json'));
  // The library in the profile, or the portable one chosen (phase-5 §5.4, ADR-342).
  const place = await libraryPlace(userData, appSettings);
  if (!place) {
    app.exit(0);
    return;
  }
  const { dbFile, backupsDir, portable } = place;
  // A full restore the user agreed to (phase-5 §5.7): swapped in before anything is opened.
  const restored = portable ? null : await applyRestore(userData, dbFile);
  if (restored && !restored.ok) notify({ level: 'error', messageKey: restored.error.messageKey });
  else if (restored?.value)
    notify({
      level: 'warning',
      messageKey: 'notice.backup.restored',
      params: {
        date: new Date(restored.value).toISOString().slice(0, 10),
        folder: displayPath(join(userData, PREVIOUS_DIR)),
      },
    });
  const opened = openDatabase({
    file: dbFile,
    migrationsDir: app.isPackaged
      ? join(process.resourcesPath, 'migrations')
      : join(import.meta.dirname, '../../src/main/db/migrations'),
    backupsDir,
    appVersion: APP_VERSION,
    exclusive: portable?.network === true && !portable.readOnly,
    // A portable library's database may come from anywhere (ADR-460, ADR-570).
    foreign: portable !== null,
  });
  if (!opened.ok) {
    if (portable && !portable.readOnly) releaseLock(portable.dataDir, me);
    const title = t(
      opened.error.code === 'DB_TOO_NEW' ? 'dialog.dbTooNew.title' : 'dialog.fatal.title',
    );
    // A portable library this Nusic can't open: the one in the profile still can (ADR-342).
    if (portable) {
      const choice = dialog.showMessageBoxSync({
        type: 'error',
        message: title,
        detail: t(opened.error.messageKey),
        buttons: [t('dialog.portable.useLocal'), t('dialog.portable.quit')],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice === 0) {
        await appSettings.save({ ...(await appSettings.load()), 'library.portablePath': '' });
        app.relaunch();
      }
    } else dialog.showErrorBox(title, t(opened.error.messageKey));
    app.exit(1);
    return;
  }
  database = opened.value;
  log.info('database open');
  const { sqlite, recovery } = database;
  let stopBeat: (() => void) | null = null;
  if (portable) {
    bindPortableRoot(sqlite, portable.folder, Date.now());
    if (portable.readOnly) notify({ level: 'warning', messageKey: 'notice.portable.readOnly' });
    else {
      stopBeat = heartbeat(portable.dataDir, me, LOCK_BEAT_MS, () => {
        // Another computer took the library over while this one slept: stop writing to it.
        dialog.showMessageBoxSync({
          type: 'error',
          message: t('dialog.portableLost.title'),
          detail: t('dialog.portableLost.detail'),
          buttons: [t('dialog.portable.quit')],
          noLink: true,
        });
        app.exit(1);
      });
      if (portable.network) notify({ level: 'warning', messageKey: 'notice.portable.network' });
    }
  }
  if (recovery) {
    notify(
      recovery.restoredFrom
        ? {
            level: 'warning',
            messageKey: 'notice.db.restored',
            params: { date: /(\d{4}-\d{2}-\d{2})/.exec(recovery.restoredFrom)?.[1] ?? '' },
          }
        : { level: 'warning', messageKey: 'notice.db.reset' },
    );
  }
  app.on('will-quit', () => {
    stopBeat?.();
    sqlite.close();
    // Only once the database is closed may another computer open it (ADR-345).
    if (portable && !portable.readOnly) releaseLock(portable.dataDir, me);
  });
  const backup = (): void => {
    backupDaily(sqlite, backupsDir).catch((e: unknown) => {
      log.warn('daily backup failed', e);
    });
  };
  backup();
  setInterval(backup, 6 * 60 * 60 * 1000).unref();

  secrets = new SecretStore(join(userData, 'secrets.bin'), {
    isAvailable: () => safeStorage.isAsyncEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptStringAsync(plain),
    decrypt: (cipher) => safeStorage.decryptStringAsync(cipher),
    backend: () =>
      process.platform === 'linux' ? safeStorage.getSelectedStorageBackend() : process.platform,
  });
  if (secrets.weak)
    log.warn('secret storage backend is basic_text; secrets would only be obfuscated');

  // The profile in use (phase-6 §6.6): the one saved, if it is still there.
  const profilesDir = join(userData, 'profiles');
  const launchedProfile = await launchProfile(
    profilesDir,
    (await appSettings.load())['profiles.active'],
  );
  settings = new SettingsStore(
    {
      app: appSettings,
      profile: jsonFileBackend(profileFile(profilesDir, launchedProfile)),
      library: librarySettingsBackend(sqlite),
      // The output module binds the device's own profile once it knows the device (ADR-243).
      device: deviceSettingsBackend(sqlite, DEFAULT_KEY),
    },
    (id, value) => {
      if (!settingById.get(id)?.hidden) emit('settings.changed', { id, value });
      downloadsSetting(id);
      analysisSetting(id);
      if (id === 'library.watch') library?.watchChanged();
      if (PLAYBACK_SETTINGS.has(id)) player.playbackSettingsChanged();
      void desktop?.settingChanged(id);
      miniSetting(id);
      output.settingChanged(id);
      if (id === 'playback.fallbackCacheMb') fallback?.trim();
      if (id.startsWith('scrobble.') || id === 'network.offline') scrobbler?.kick();
      if (id.startsWith('integrations.')) integrationsSetting(id);
      profiles?.settingChanged(id);
    },
    safeMode,
  );
  await settings.load();
  // The tray asks for the list synchronously; it is kept as last published.
  let profileView: ProfilesView | null = null;
  const profileList = createProfiles({
    dir: profilesDir,
    active: launchedProfile,
    settings,
    publish: (view) => {
      profileView = view;
      emit('profiles.changed', view);
      desktop?.refresh();
    },
    trash: (path) => osShell.trashItem(path),
    scheduled: (name) => {
      notify({ level: 'info', messageKey: 'notice.profile.scheduled', params: { name } });
    },
  });
  profiles = profileList;
  profileView = await profileList.view();
  // The desktop palette file the user synced (phase-6 §6.3), watched from now on. Only its
  // commands set the (hidden) setting, and they move the watch themselves.
  desktopPalette = createDesktopPalette((view) => {
    emit('desktopPalette.changed', view);
  });
  void desktopPalette.watch(settings.get('appearance.desktopPaletteFile'));
  app.on('will-quit', () => void desktopPalette?.close());
  // The user's stylesheet (phase-6 §6.4), watched the same way; a refused write says why once.
  let cssProblem: UserCss['problem'] = null;
  userCss = createUserCss((view) => {
    emit('customCss.changed', view);
    if (view.problem && view.problem !== cssProblem)
      notify({
        level: 'warning',
        messageKey: `customCss.problem.${view.problem}`,
        params: { name: view.name ?? '' },
      });
    cssProblem = view.problem;
  });
  void userCss.watch(settings.get('appearance.customCssFile'));
  app.on('will-quit', () => void userCss?.close());
  // The user's themes (phase-6 §6.2, ADR-390): saved by the editor, imported and exported as packs.
  // Safe mode shows no theme stylesheet, even in the editor's preview.
  const shownThemes = (list: UserTheme[]): UserTheme[] =>
    safeMode ? list.map((x) => ({ ...x, css: null })) : list;
  const userThemes = createThemes(
    join(userData, 'themes'),
    (list) => {
      emit('themes.changed', { themes: shownThemes(list) });
    },
    (path) => osShell.trashItem(path),
  );
  themes = userThemes;
  const themesLoaded = userThemes.load().catch((e: unknown) => {
    log.error('user themes failed to load', e);
  });
  output = createOutput({
    sqlite,
    settings,
    apply: (p) => {
      emit('output.apply', p);
    },
    publish: (v) => {
      emit('output.changed', v);
    },
    deviceChanged: () => {
      player.deviceChanged(settings.get('hearing.deviceChangeVolume'));
    },
  });

  // Up Next, the deck and resume points name tracks by ID: a portable library keeps its own,
  // under a name made from its UUID (never the UUID itself: the library's file could say anything).
  const sessionDir = portable
    ? join(
        userData,
        'session',
        `portable-${createHash('sha256')
          .update(
            String(
              sqlite.prepare("SELECT value FROM meta WHERE key = 'library_uuid'").pluck().get(),
            ),
          )
          .digest('hex')
          .slice(0, 16)}`,
      )
    : join(userData, 'session');
  const queueFile = jsonFile(join(sessionDir, 'queue.json'), QueueStateSchema);
  const deckFile = jsonFile(join(sessionDir, 'deck.json'), DeckMemoSchema);
  const resumeFile = jsonFile(join(sessionDir, 'resume.json'), ResumeSchema);
  player = new Player({
    load: (p) => {
      emit('player.load', p);
    },
    next: (p) => {
      emit('player.next', p);
    },
    output: (p) => {
      emit('player.output', p);
    },
    publish: (s) => {
      emit('player.changed', s);
      analysis?.kick(); // the playing track and Up Next go first
      desktop?.refresh();
      remote?.kick();
    },
    saveQueue: (s) => {
      queueFile.write(s);
    },
    // On every engine report: the tray's Play / Pause and the taskbar follow.
    saveDeck: (d) => {
      deckFile.write(d);
      desktop?.refresh();
      remote?.kick();
    },
    notify,
    clearManualOnActivate: () => settings.get('playback.clearQueueOnPlay'),
    volumeCap: () => settings.get('device.volumeCap'),
    bufferCapMb: () => settings.get('playback.bufferCapMb'),
    joinSettings: () => ({
      crossfadeSeconds: settings.get('playback.crossfadeSeconds'),
      gapless: settings.get('playback.gapless'),
      skipSilence: settings.get('playback.skipSilence'),
    }),
    // Normalization travels with each track (phase-4 §4.2, ADR-237); auto depends on the queue.
    playback: (id) => ({
      ...playbackInfo(sqlite, id),
      gainDb: trackGainDb(
        sqlite,
        id,
        resolveMode(settings.get('playback.normalization'), player.snapshot()),
        settings.get('playback.targetLufs'),
      ),
    }),
    now: Date.now,
    rng: Math.random,
    listened: (l) => {
      listening.record(l);
    },
    schedule: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => {
        clearTimeout(timer);
      };
    },
    sleep: (p) => {
      emit('player.sleep', p);
    },
    saveResume: (entries) => {
      resumeFile.write(entries);
    },
    breakMinutes: () => settings.get('hearing.breakMinutes'),
    whyUnplayable: (id) => fallback?.reason(id) ?? null,
  });
  // Plays, skips, ratings and Loved (phase-4 §4.5, ADR-260).
  const listening = createListening({
    sqlite,
    current: () => player.snapshot().current,
    changed: () => {
      emit('library.changed', { kinds: ['tracks'] });
    },
    // A listen that counts is queued for scrobbling with it (ADR-302).
    recorded: (l) => {
      scrobbler?.recorded(l);
    },
    // Where it played as the listen ended; unnamed (no device listed yet) is NULL (ADR-467).
    device: () => output.label() || null, // '' before any device is named
  });
  player.restore(await queueFile.read(), await deckFile.read(), await resumeFile.read());
  registerPlayerCommands(player);
  powerMonitor.on('suspend', () => {
    player.sleep(true);
  });
  powerMonitor.on('resume', () => {
    player.sleep(false);
  });
  // Quit waits (up to 2 s) for the session files, with the position as of now.
  let flushing = false;
  app.on('before-quit', (e) => {
    if (flushing) return;
    player.endListen();
    player.persist();
    if (!queueFile.busy && !deckFile.busy && !resumeFile.busy) return;
    flushing = true;
    e.preventDefault();
    void Promise.race([
      Promise.all([queueFile.flushed(), deckFile.flushed(), resumeFile.flushed()]),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]).finally(() => {
      app.quit();
    });
  });

  // The tray's and taskbar's playing track, read once per track and again after a library change.
  let summary:
    (Omit<Playing, 'trackId' | 'playing' | 'position'> & { id: number; title: string }) | null =
    null;
  library = createLibrary({
    sqlite,
    pickFolder: async () => {
      const ui = getWindow('ui');
      const opts = { properties: ['openDirectory' as const] };
      const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    managedDir: () => join(app.getPath('music'), DEFAULT_MANAGED_DIR_NAME),
    spawnScanner: () =>
      utilityProcess.fork(join(import.meta.dirname, 'scanner.js'), [], {
        serviceName: `${APP_NAME} scanner`,
      }),
    coversDir: place.coversDir,
    decodeCover,
    onScan: (p) => {
      emit('library.scan', p);
    },
    fallbackBlocked: () => ffmpegMissing,
    portable: portable !== null,
    watch: () => settings.get('library.watch'),
    onChanged: (p) => {
      emit('library.changed', p);
      if (p.kinds.includes('tracks')) {
        analysis?.kick(); // scans and downloads alike
        history?.kick();
        summary = null; // a tag edit of the playing track
        desktop?.refresh();
      }
    },
  });
  const lib = library;
  /** Resolved once the tool manager has looked for its tools, whatever it found. */
  let toolsStarted = (): void => undefined;
  const toolsReady = new Promise<void>((resolve) => {
    toolsStarted = resolve;
  });
  // One ffmpeg pass per track, in the background, started from the analyzer utility (phase-4
  // §4.2, ADR-233, ADR-535).
  const analyzer = createAnalyzer({
    spawn: () =>
      utilityProcess.fork(join(import.meta.dirname, 'analyzer.js'), [], {
        serviceName: `${APP_NAME} analyzer`,
      }),
  });
  // Asked once: the queue asks for its worker count every time it looks for work (ADR-536).
  const halfTheCores = Math.max(1, Math.floor(availableParallelism() / 2));
  const analysisQueue = createAnalysis({
    sqlite,
    analyze: async ({ id, durationMs, sampleRate }, signal) => {
      const target = lib.resolveTrack(String(id));
      if (!target) return err('ANALYSIS_MISSING', 'error.analysis.missing');
      const ffmpeg = await tools.resolve('ffmpeg');
      if (!ffmpeg.ok) return ffmpeg;
      const { path, root } = target;
      return analyzer.analyze(
        { exe: ffmpeg.value, userData, path, root, durationMs, sampleRate },
        signal,
      );
    },
    priority: () => player.upNextTracks(),
    workers: () => settings.get('analysis.workers') || halfTheCores,
    gapMs: ANALYSIS_GAP_MS,
    backlog: () => settings.get('analysis.background'),
    paused: () =>
      !toolsUp
        ? 'tool'
        : settings.get('analysis.pauseOnBattery') && powerMonitor.isOnBatteryPower()
          ? 'battery'
          : null,
    // The playing song's peaks just arrived: its seek bar becomes a waveform (phase-7 §7.3).
    saved: (id) => {
      if (id === player.currentTrack) emit('waveform.changed', { trackId: id });
    },
  });
  analysis = analysisQueue;
  const waveforms = createWaveforms({
    sqlite,
    resolveTrack: (id) => lib.resolveTrack(id),
    // At launch the restored song is asked for before the tools are found (ADR-481).
    chapters: async ({ path, root }, durationMs) => {
      await toolsReady;
      const ffprobe = await tools.resolve('ffprobe');
      if (!ffprobe.ok) return ffprobe;
      return analyzer.chapters({ exe: ffprobe.value, userData, path, root, durationMs });
    },
    changed: (trackId) => {
      emit('waveform.changed', { trackId });
    },
  });
  powerMonitor.on('on-ac', () => {
    analysisQueue.kick();
  });
  app.on('will-quit', () => {
    analysisQueue.stop();
    analyzer.stop();
  });
  analysisSetting = (id) => {
    if (id.startsWith('analysis.')) analysisQueue.kick();
  };
  const reader = new Search(sqlite);
  // `nusic --play <query>` and the palette (phase-5 §5.3): what a library search finds, in order.
  onMainCommand('library.play', ({ query }) => {
    const { tracks } = reader.search(query);
    if (tracks.length === 0) {
      notify({ level: 'info', messageKey: 'notice.library.noMatch', params: { query } });
      return err('LIBRARY_NO_MATCH', 'notice.library.noMatch');
    }
    player.activate({ kind: 'search', name: query }, tracks, 0);
    return ok({});
  });
  const coverPalette = createCoverPalettes(place.coversDir, coverSwatches);
  // Native, so no theme can restyle or hide it (security.md §7). Cancel is the default.
  const ask = async ({ message, detail, yes, checkbox }: Question) => {
    const ui = getWindow('ui');
    const opts = {
      type: 'warning' as const,
      message,
      detail,
      buttons: [yes, t('dialog.cancel')],
      defaultId: 1,
      cancelId: 1,
      noLink: true,
      ...(checkbox ? { checkboxLabel: checkbox.label, checkboxChecked: checkbox.checked } : {}),
    };
    const r = ui ? await dialog.showMessageBox(ui, opts) : await dialog.showMessageBox(opts);
    return { yes: r.response === 0, checked: r.checkboxChecked };
  };
  const confirm = async (q: Omit<Question, 'checkbox'>): Promise<boolean> => (await ask(q)).yes;
  const pickFolder = async (): Promise<string | null> => {
    const ui = getWindow('ui');
    const opts = { properties: ['openDirectory' as const, 'createDirectory' as const] };
    const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    return r.canceled ? null : (r.filePaths[0] ?? null);
  };
  seedBuiltins(sqlite);
  // Reads too slow for main (smart playlists, stats, the Doctor's checks) run on a worker over a
  // read-only connection (architecture.md §3, ADR-465).
  const reads = readsFor(sqlite, {
    dbFile,
    workerFile: join(import.meta.dirname, 'db-reader.js'),
    exclusive: portable?.network === true && !portable.readOnly,
  });
  app.on('will-quit', () => {
    reads.stop();
  });
  const playlists = createPlaylists({
    sqlite,
    reads,
    upNext: () => player.upNextTracks(),
    confirm,
    saveFile: async (name, format) => {
      const ui = getWindow('ui');
      const opts = {
        defaultPath: join(app.getPath('music'), name),
        filters: [
          format === 'm3u8'
            ? { name: t('playlist.m3u8'), extensions: ['m3u8', 'm3u'] }
            : { name: t('playlist.jspf'), extensions: ['jspf', 'json'] },
        ],
        // Linux leaves the overwrite question off by default.
        properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const],
      };
      const r = ui ? await dialog.showSaveDialog(ui, opts) : await dialog.showSaveDialog(opts);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickFolder,
    notify,
    onChanged: () => {
      emit('library.changed', { kinds: ['playlists'] });
    },
    open: (view) => void dispatch('nav.go', { view }, 'menu'),
  });
  app.on('will-quit', () => {
    lib.stop();
  });

  // The only HTTP client (security.md §4, ADR-080); every exchange lands in Network Activity,
  // and so does every yt-dlp run.
  const recordNet = netLogWriter(sqlite);
  const http = createNetClient({
    transport: electronTransport,
    isOffline: () => settings.get('network.offline'),
    record: recordNet,
  });
  /** Whether ffmpeg can run now: tracks in fallback formats are unsupported without it. */
  const checkFfmpeg = (): void => {
    void tools.resolve('ffmpeg').then((r) => {
      if (ffmpegMissing === !r.ok) return;
      ffmpegMissing = !r.ok;
      // Folders lists those tracks, or stops listing them.
      if (ready.has('ui')) emit('tools.changed', {});
    });
  };
  tools = createTools({
    userData,
    http,
    settings,
    notify,
    changed: () => {
      if (toolsUp) checkFfmpeg();
      if (ready.has('ui')) emit('tools.changed', {});
      if (toolsUp) analysis?.toolsChanged();
      if (toolsUp) void imports.search(); // yt-dlp may have arrived for an import's songs
    },
    ui: () => getWindow('ui'),
    workerFile: join(import.meta.dirname, 'tool-verify.js'),
    display: displayPath,
  });
  app.on('will-quit', () => {
    tools.stop();
  });
  fallback = createFallback({
    dir: join(userData, 'cache', 'fallback'),
    userData,
    tools,
    capBytes: () => settings.get('playback.fallbackCacheMb') * 1024 * 1024,
    floorBytes: () => settings.get('downloads.diskFloorMb') * 1024 * 1024,
    codec: (id) =>
      (sqlite.prepare('SELECT codec FROM tracks WHERE id = ?').pluck().get(id) as
        string | null | undefined) ?? null,
  });
  const transcoder = fallback;
  app.on('will-quit', () => {
    transcoder.stop();
  });
  // taglib-wasm in the tagger utility (ADR-009, ADR-127); writes stay inside a library root or
  // a download's staging folder.
  const roots = new Roots(sqlite);
  const tagWriter = createTaglibTagWriter({
    spawn: () =>
      utilityProcess.fork(join(import.meta.dirname, 'tagger.js'), [], {
        serviceName: `${APP_NAME} tagger`,
      }),
    roots: () => roots.active().map((r) => r.path),
    staging: join(userData, 'staging'),
  });
  const appInfo = () => ({
    name: APP_NAME,
    version: APP_VERSION,
    electron: process.versions.electron,
    chrome: process.versions.chrome,
    node: process.versions.node,
    platform: process.platform,
    flavor: FLAVOR,
    safeMode,
    window: madeChrome,
  });
  /** The library manifest (phase-5 §5.4); made after the downloads, which call it back. */
  let manifestFilled = (_kind: string, _sourceId: string, _trackId: number): void => undefined;
  // One MusicBrainz client, one request a second, for downloads and auto-tag (services.md).
  const musicbrainz = createMusicBrainz({ http, cacheDir: join(userData, 'cache', 'caa') });
  const downloads = createDownloads({
    userData,
    musicbrainz,
    toolsReady,
    sqlite,
    tools,
    library: lib, // an indexed download changes tracks, which kicks the analysis (ADR-233)
    http,
    playlists,
    settings,
    ask: confirm,
    record: recordNet,
    tagWriter,
    squareArt,
    outside: outsideUrls,
    notify,
    publish: (jobs) => {
      emit('downloads.changed', { jobs });
    },
    previewed: (p) => {
      emit('import.previewed', p);
    },
    found: (r) => {
      emit('find.results', r);
    },
    downloaded: (sourceId, trackId) => {
      imports.downloaded(sourceId, trackId);
    },
    sourced: (kind, sourceId, trackId) => {
      manifestFilled(kind, sourceId, trackId);
    },
    playClip: (url) => {
      emit('preview.load', { url });
    },
    publishQueue: (queue) => {
      emit('downloads.queue', queue);
    },
    nav: (view) => void dispatch('nav.go', { view }, 'menu'),
    about: () => ({ ...appInfo(), arch: process.arch }),
    copy: (text) => clipboard.writeText(text),
    ...testSpacing(),
  });
  // The tag editor (phase-4 §4.6) and the one place `edit.undo` reverts every kind of entry.
  const undoLog = new UndoLog(sqlite, Date.now);
  const tagEditor = createTagEditor({
    sqlite,
    // Every write of a library file waits for analysis to let go of it (ADR-449).
    writer: { write: (...a) => analysisQueue.writing(() => tagWriter.write(...a)) },
    roots,
    undoLog,
    undoDir: join(userData, 'undo'),
    settings,
    confirm,
    notify,
    rescan: (rootId) => lib.scanner.enqueue(rootId),
    // A stored cover's original bytes, for the Doctor's art fix (ADR-294); the hash is schema-checked.
    cover: async (hash) => {
      const mime: unknown = sqlite
        .prepare('SELECT mime FROM covers WHERE hash = ?')
        .pluck()
        .get(hash);
      const file = coverFile(place.coversDir, hash);
      if (typeof mime !== 'string' || file === null) return null;
      const data = await readFile(file).catch(() => null);
      return data && { data, mime };
    },
    enrich: (info, durationS, group) => musicbrainz.enrich(info, durationS, group),
    acoustid: createAcoustid({ tools, http, userData }),
  });
  void tagEditor.sweep();
  /** matching.md §5's thresholds, read for each song searched or searched again. */
  const matchThresholds = () => ({
    auto: settings.get('matching.autoThreshold'),
    // Never above the auto threshold: what would be accepted is at least worth a review.
    review: Math.min(
      settings.get('matching.reviewThreshold'),
      settings.get('matching.autoThreshold'),
    ),
  });
  // The review queue (phase-3 §3.3): the songs an import couldn't match with confidence.
  const review = createReview({
    sqlite,
    search: (query, signal) => downloads.search(query, signal),
    thumbnail: (url) => downloads.thumbnail(url),
    preview: (id, durationS) => downloads.previewVideo(id, durationS),
    thresholds: matchThresholds,
    undoLog,
    notify,
    changed: () => {
      emit('imports.changed', {});
    },
    playlistsChanged: () => {
      emit('library.changed', { kinds: ['playlists'] });
    },
  });
  app.on('will-quit', () => {
    review.stop();
  });
  // Lyrics (phase-4 §4.7): the library's, LRCLIB's when turned on, and the editor's.
  const lyrics = createLyrics({
    sqlite,
    store: new LyricsStore(sqlite),
    lrclib: createLrclib({ http }),
    root: (id) => roots.get(id),
    setting: (id) => settings.get(id),
    trash: (path) => osShell.trashItem(path),
    changed: (trackId) => {
      emit('lyrics.changed', { trackId });
    },
    notify,
  });
  onMainCommand('lyrics.save', ({ trackId, lyrics: l }) => lyrics.save(trackId, l));
  // Stats and scrobbling (phase-4 §4.9): stats from local plays only, read on the worker (ADR-465);
  // each scrobbling service off until the user connects it with their own credentials, kept in
  // the secret store (ADR-300).
  const SCROBBLE_SETTING = {
    listenbrainz: 'scrobble.listenbrainz',
    lastfm: 'scrobble.lastfm',
  } as const;
  const scrobbles = createScrobbler({
    sqlite,
    http,
    secrets,
    enabled: (s) => settings.get(SCROBBLE_SETTING[s]),
    setEnabled: (s, on) => {
      void settings.set(SCROBBLE_SETTING[s], on);
    },
    openExternal: (url) => {
      openExternalSafe(url);
    },
    changed: (status) => {
      emit('scrobble.changed', status);
    },
    notify,
  });
  scrobbler = scrobbles;
  void scrobbles.start();
  app.on('will-quit', () => {
    scrobbles.stop();
  });
  onMainCommand('scrobble.disconnect', ({ service }) => scrobbles.disconnect(service));
  onMainCommand('scrobble.cancelSignIn', () => {
    scrobbles.cancelSignIn();
  });
  // Removing songs (phase-4 §4.9): "Remove from library" and "Delete file…" from the song menu, the
  // palette and the Stats page, and the Doctor's fixes, all through one path (ADR-200–203).
  const removal = createRemoval({
    sqlite,
    repo: new LibraryRepo(sqlite),
    undoLog,
    ask,
    trash: (path) => analysisQueue.writing(() => osShell.trashItem(path)),
    notify,
    changed: (gone) => {
      if (gone.size > 0) player.dropTracks(gone);
      emit('library.changed', { kinds: ['tracks', 'albums', 'artists', 'playlists'] });
    },
    rescan: (rootId) => void lib.scanner.enqueue(rootId),
  });
  onMainCommand('track.removeFromLibrary', ({ trackIds }) =>
    removal.remove(trackIds, { ask: true }),
  );
  onMainCommand('track.deleteFile', ({ trackIds }) =>
    removal.trash(
      trackIds.map((trackId) => ({ trackId, keep: null })),
      { offerExclude: true },
    ),
  );
  onMainCommand('library.addBackRemoved', ({ rootId }) => {
    removal.addBack(rootId);
  });
  // The Library Doctor (phase-4 §4.8): checks over the library; fixes only from its preview. The
  // prober utility reads the files (ADR-291); the checks run on a worker thread.
  const prober = createProber(() =>
    utilityProcess.fork(join(import.meta.dirname, 'prober.js'), [], {
      serviceName: `${APP_NAME} prober`,
    }),
  );
  const doctor = createDoctor({
    sqlite,
    checks: reads,
    removal,
    prober: { ...prober, splice: (f) => analysisQueue.writing(() => prober.splice(f)) },
    undoLog,
    tools,
    userData,
    confirm,
    notify,
    rescan: (rootId) => lib.scanner.enqueue(rootId),
    analyze: () => {
      analysisQueue.kick();
    },
    changed: () => {
      emit('doctor.changed', {});
    },
  });
  doctorSpectrum = (id) => doctor.resolveSpectrum(id);
  onMainCommand('doctor.check', () => {
    doctor.check();
  });
  onMainCommand('doctor.measure', () => {
    doctor.measure();
  });
  onMainCommand('doctor.unignore', () => {
    doctor.unignore();
  });
  onMainCommand('doctor.setIgnored', ({ check, keys }) => {
    doctor.ignore(check, keys);
  });
  onMainCommand('doctor.remove', ({ trackIds }) => doctor.remove(trackIds));
  onMainCommand('doctor.trash', ({ items }) => doctor.trash(items));
  onMainCommand('doctor.remux', ({ trackIds }) => doctor.remux(trackIds));
  app.on('will-quit', () => {
    doctor.stop();
  });
  registerUndo(undoLog, notify, {
    history_import: (e) => history?.undo(e.payload.id),
    ...removal.undo,
    ...doctor.undo,
    review: (e) => {
      review.undo(e.payload);
    },
    playlist_edit: (e) => {
      playlists.undo(e);
    },
    playlist_delete: (e) => {
      playlists.undo(e);
    },
    tag_edit: (e) => tagEditor.undo(e.payload),
    file_move: (e) => tagEditor.undo(e.payload),
  });
  downloadsThumb = (id) => downloads.thumb(id);
  downloadsClip = (token) => downloads.clip(token);
  downloadsSetting = (id) => {
    downloads.settingChanged(id);
    if (id === 'network.offline' && !settings.get('network.offline')) void imports.search();
  };
  app.on('will-quit', () => {
    downloads.stop();
  });

  // Playlist files (phase-3 §3.1): read in the parser utility, matched against the library only
  // (security.md threat 19, ADR-150).
  const imports = createImports({
    sqlite,
    parse: createParser(() =>
      utilityProcess.fork(join(import.meta.dirname, 'parser.js'), [], {
        serviceName: `${APP_NAME} parser`,
      }),
    ),
    pickFile: async () => {
      const ui = getWindow('ui');
      const opts = {
        properties: ['openFile' as const],
        filters: [{ name: t('import.files.filter'), extensions: [...IMPORT_EXTENSIONS] }],
      };
      const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    createPlaylist: (name) => playlists.create(name),
    // Songs the library lacks, looked for on YouTube under the downloads' budget and cache (3.2).
    search: (query, signal) => downloads.search(query, signal),
    queue: (urls) => downloads.queueMatched(urls),
    thresholds: matchThresholds,
    notify,
    publishDraft: (draft) => {
      emit('imports.draft', { draft });
    },
    changed: () => {
      emit('imports.changed', {});
    },
    playlistsChanged: () => {
      emit('library.changed', { kinds: ['playlists'] });
    },
    open: (view) => void dispatch('nav.go', { view }, 'menu'),
  });
  app.on('will-quit', () => {
    imports.stop();
  });
  // Spotify import (phase-3 §3.4): off until the user connects their own app; titles and artists
  // only, read into an import draft as a file would be (ADR-180 to ADR-186).
  const spotify = createSpotify({
    http,
    secrets,
    openExternal: (url) => {
      openExternalSafe(url);
    },
    copy: (text) => clipboard.writeText(text),
    isOffline: () => settings.get('network.offline'),
    changed: (status) => {
      emit('spotify.changed', status);
    },
    notify,
    draft: (lists, source) => {
      imports.fromLists('spotify-api', source, lists);
    },
  });
  void spotify.start();
  app.on('will-quit', () => {
    spotify.stop();
  });
  onMainCommand('spotify.cancelSignIn', () => {
    spotify.cancelSignIn();
  });
  onMainCommand('spotify.copySignInLink', () => spotify.copySignInLink());
  onMainCommand('spotify.disconnect', () => spotify.disconnect());
  onMainCommand('spotify.read', ({ ids, liked }) => spotify.read(ids, liked));
  // Other sources (phase-3 §3.5): a public Deezer playlist, Last.fm loved tracks and ListenBrainz
  // playlists, read into an import draft; the last two with the Scrobbling page's connections.
  const sources = createSources({
    http,
    lastfm: () => scrobbles.credentials('lastfm'),
    listenbrainz: () => scrobbles.credentials('listenbrainz'),
    notify,
    draft: (format, source, lists) => {
      imports.fromLists(format, source, lists);
    },
  });
  onMainCommand('import.deezer', ({ link }) => sources.deezer(link));
  onMainCommand('import.lastfmLoved', () => sources.lastfmLoved());
  onMainCommand('import.listenbrainz', ({ ids }) => sources.listenbrainz(ids));
  // Listening history (phase-3 §3.7): export files read by the parser utility, Last.fm's scrobbles
  // through 4.9's client at 3.5's pace; plays labelled as imported and never scrobbled.
  const readHistory = createChildJob<{ history: string }, typeof HistoryFileSchema>(
    () =>
      utilityProcess.fork(join(import.meta.dirname, 'parser.js'), [], {
        serviceName: `${APP_NAME} parser`,
      }),
    HistoryFileSchema,
  );
  const historyService = createHistory({
    sqlite,
    parse: (path) => readHistory({ history: path }),
    pick: async () => {
      const ui = getWindow('ui');
      // Windows and Linux pick folders here, macOS files or folders: an export is a folder.
      const opts = {
        properties: ['openFile' as const, 'openDirectory' as const, 'multiSelections' as const],
      };
      const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : r.filePaths;
    },
    confirm,
    lastfm: () => scrobbles.credentials('lastfm'),
    paced: (read) => sources.paced(read),
    http,
    undoLog,
    notify,
    changed: (state) => {
      if (ready.has('ui')) emit('history.changed', state);
    },
  });
  history = historyService;
  void historyService.start();
  app.on('will-quit', () => {
    historyService.stop();
  });

  // Linked playlists and followed uploads (phase-3 §3.6): re-checked while the app runs, through
  // Spotify's client or a yt-dlp resolve under the rate budget; offline mode holds them.
  const linked = createLinked({
    sqlite,
    readList: (ref) => spotify.readList(ref),
    listEntries: (url, items) => downloads.listEntries(url, items),
    queue: (urls) => downloads.queueMatched(urls, true),
    match: () => void imports.resume(),
    createPlaylist: (name, origin) => playlists.create(name, origin),
    current: () => player.currentTrack,
    openExternal: (url) => openExternalSafe(url),
    isOffline: () => settings.get('network.offline'),
    notify,
    changed: () => {
      emit('library.changed', { kinds: ['playlists'] });
    },
    open: (view) => void dispatch('nav.go', { view }, 'menu'),
  });
  app.on('will-quit', () => {
    linked.stop();
  });

  // Folders and portability (phase-5 §5.4): watch folders, the portable library's commands,
  // device sync and the library manifest. Their state is one request; one event says it changed.
  const portabilityChanged = (): void => {
    if (ready.has('ui')) emit('portability.changed', {});
  };
  const templates = () => ({
    album: settings.get('library.namingTemplate'),
    singles: settings.get('library.singlesTemplate'),
  });
  const watchStaging = join(userData, 'watch-staging');
  const watchFolders = createWatchFolders({
    folders: () => settings.get('watch.folders'),
    saveFolders: (list) => settings.set('watch.folders', list),
    handled: jsonFile(join(userData, 'session', 'watch-handled.json'), HandledSchema),
    pickFolder,
    libraryRoots: () => roots.active().map((r) => r.path),
    managedRoot: () => lib.managedRoot(settings.get('downloads.destination')),
    staging: watchStaging,
    readTags: readTagsWith(() =>
      utilityProcess.fork(join(import.meta.dirname, 'scanner.js'), [], {
        serviceName: `${APP_NAME} scanner`,
      }),
    ),
    index: (rootId, rel) => lib.index(rootId, rel),
    templates,
    floorBytes: () => settings.get('downloads.diskFloorMb') * 1024 * 1024,
    notify,
    changed: portabilityChanged,
  });
  app.on('will-quit', () => {
    watchFolders.stop();
  });
  registerPortableCommands({
    current: portable,
    pickFolder,
    confirm,
    choose: (folder) => settings.set('library.portablePath', folder),
    restart: () => {
      app.relaunch();
      app.quit();
    },
  });
  const deviceSync = createDeviceSync({
    sqlite,
    userData,
    ffmpeg: () => tools.resolve('ffmpeg'),
    pickFolder,
    libraryRoots: () => roots.active().map((r) => r.path),
    playlist: (id) => playlists.get(id),
    setting: (id) => settings.get(id),
    setDestination: (path) => settings.set('sync.destination', path),
    templates,
    notify,
    changed: portabilityChanged,
  });
  app.on('will-quit', () => {
    deviceSync.stop();
  });
  const manifestFilter = [{ name: t('manifest.filter'), extensions: [MANIFEST_EXT] }];
  const manifestState = createManifests({
    sqlite,
    saveFile: async (name) => {
      const ui = getWindow('ui');
      const opts = {
        defaultPath: join(app.getPath('documents'), name),
        filters: manifestFilter,
        properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const],
      };
      const r = ui ? await dialog.showSaveDialog(ui, opts) : await dialog.showSaveDialog(opts);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    pickFile: async () => {
      const ui = getWindow('ui');
      const opts = { properties: ['openFile' as const], filters: manifestFilter };
      const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    createPlaylist: (name) => playlists.create(name),
    queue: (urls) => downloads.queueMatched(urls),
    notify,
    changed: portabilityChanged,
    playlistsChanged: () => {
      emit('library.changed', { kinds: ['playlists'] });
    },
  });
  manifestFilled = (kind, sourceId, trackId) => {
    manifestState.filled(kind, sourceId, trackId);
  };

  // When each integration last connected or sent anything, for the privacy view (§5.7, ADR-377).
  const usedFile = jsonFile(join(userData, 'privacy.json'), LastUsedSchema);
  const lastUsed = (await usedFile.read()) ?? {};
  const usedSaved: Partial<Record<IntegrationId, number>> = {};
  const used = (id: IntegrationId): void => {
    lastUsed[id] = Date.now();
    // The now-playing file and Discord can change every few seconds: each saved once a minute.
    if (Date.now() - (usedSaved[id] ?? 0) < 60_000) return;
    usedSaved[id] = Date.now();
    usedFile.write(lastUsed);
  };
  // App updates (§5.7, ADR-375, ADR-521–523): checked daily from a minute after launch. AppImage
  // and NSIS installs download the update through the net client and offer Restart to update.
  const offline = (): boolean => settings.get('network.offline');
  // E2E only: a pretend AppImage that finds and "downloads" an update without the network.
  const fake =
    FLAVOR !== 'release' && process.env.NUSIC_TEST_UPDATE === '1'
      ? fakeUpdate(recordNet, offline)
      : null;
  const kind = fake
    ? 'appimage'
    : installKind({
        packaged: app.isPackaged,
        flavor: FLAVOR,
        platform: process.platform,
        env: process.env,
        execPath: process.execPath,
      });
  const installer =
    fake?.installer ??
    (installs(kind)
      ? createInstaller({
          http,
          kind,
          version: APP_VERSION,
          isOffline: offline,
          userData,
          configPath: join(process.resourcesPath, 'app-update.yml'),
          onQuit: (handler) => {
            app.once('quit', (_e, code) => {
              handler(code);
            });
          },
          // Read at quit: only what Restart to update would install, and only with checks on.
          installOnQuit: () =>
            !sessionEnding &&
            settings.get('updates.installOnQuit') &&
            settings.get('updates.check') &&
            updates.isReady(),
          relaunch: (execPath) => {
            app.relaunch({ execPath, args: relaunchArgs(process.argv, false) });
          },
          diskFloor: () => settings.get('downloads.diskFloorMb') * 1024 * 1024,
        })
      : null);
  const updates = createUpdates({
    http: fake?.http ?? http,
    kind,
    version: APP_VERSION,
    enabled: () => settings.get('updates.check'),
    prerelease: () => settings.get('updates.prerelease'),
    isOffline: offline,
    file: jsonFile(join(userData, 'updates.json'), UpdatesFileSchema),
    notify,
    ...(installer ? { installer } : {}),
  });
  const updateTick = (): void => void updates.check(false);
  const updateTimers = [setTimeout(updateTick, 60_000), setInterval(updateTick, 60 * 60_000)];
  for (const timer of updateTimers) timer.unref();
  app.on('will-quit', () => {
    for (const timer of updateTimers) clearTimeout(timer);
  });
  onMainCommand('app.checkForUpdates', async () => {
    const r = await updates.check(true);
    if (!r.ok) notify({ level: 'warning', messageKey: r.error.messageKey });
    else if ((await updates.view()).latest === null)
      notify({ level: 'info', messageKey: 'notice.updates.current' });
    return r;
  });
  // Restart to update (ADR-523): the update installs only here, or at quit if the user said so.
  onMainCommand('app.installUpdate', async () => {
    const r = await updates.install();
    if (r.ok) app.quit();
    else notify({ level: 'warning', messageKey: r.error.messageKey });
    return r;
  });
  onMainCommand('app.openReleasePage', async () => {
    const page = await updates.releasePage();
    return page !== null && openExternalSafe(page)
      ? ok({})
      : err('UPDATES_NONE', 'error.updates.none');
  });
  // Local sources (security.md threat 9): turning them on asks natively, so no page can (ADR-327).
  onMainCommand('network.setLocalSources', async ({ on }) => {
    if (
      on &&
      !(await confirm({
        message: t('privacy.localSources.confirm'),
        detail: t('privacy.localSources.detail'),
        yes: t('privacy.localSources.yes'),
      }))
    )
      return ok({});
    return settings.set('network.allowLocalSources', on);
  });
  /** What Diagnostics shows, and its report's facts. */
  const diagnostics = () => {
    const count = (table: string): number =>
      sqlite.prepare(`SELECT count(*) FROM ${table}`).pluck().get() as number;
    return {
      versions: appInfo(),
      secrets: { backend: secrets.backend, weak: secrets.weak, unreadable: secrets.unreadable },
      db: {
        schemaVersion: APP_SCHEMA_VERSION,
        minAppVersion: MIN_APP_VERSION,
        tracks: count('tracks'),
        albums: count('albums'),
        artists: count('artists'),
        sizeBytes: statSync(dbFile).size,
        journalMode: String(sqlite.pragma('journal_mode', { simple: true })),
        backups: listBackups(backupsDir).length,
      },
      library: lib.diagnostics(),
      analysis: analysisQueue.status(),
      errors: recentProblems().map((line) => (line.split('\n')[0] ?? '').slice(0, 500)),
    };
  };
  // Saved sign-ins this launch can't read (ADR-582): only the user chooses to start over.
  onMainCommand('secrets.setAside', async () => {
    if (!secrets.unreadable) return ok({});
    const yes = await confirm({
      message: t('diagnostics.secretsSetAsideConfirm'),
      detail: t('diagnostics.secretsSetAsideDetail'),
      yes: t('diagnostics.secretsSetAside'),
    });
    return yes ? secrets.setAside() : ok({});
  });
  onMainCommand('diagnostics.copyReport', async () => {
    const d = diagnostics();
    const a = d.analysis;
    const c = d.library.covers;
    const text = diagnosticsReport({
      app: { ...appInfo(), arch: process.arch },
      tools: (await tools.status()).tools,
      facts: [
        ['Safe mode', String(safeMode)],
        [
          'Secret storage',
          `${d.secrets.backend}${d.secrets.weak ? ' (weak)' : ''}${d.secrets.unreadable ? ' (saved file unreadable)' : ''}`,
        ],
        ['Database schema', d.db.schemaVersion],
        ['Database size (bytes)', d.db.sizeBytes],
        ['Journal mode', d.db.journalMode],
        ['Database backups kept', d.db.backups],
        [
          'Tracks, albums, artists',
          `${String(d.db.tracks)}, ${String(d.db.albums)}, ${String(d.db.artists)}`,
        ],
        ['Library folders (watched)', `${String(d.library.roots)} (${String(d.library.watched)})`],
        ['Folders rescanned on a timer', d.library.periodic.length],
        [
          'Covers ready, waiting, failed',
          `${String(c.ready)}, ${String(c.pending)}, ${String(c.failed)}`,
        ],
        [
          'Analysis',
          `${a.state}: ${String(a.done)} done, ${String(a.pending)} waiting, ${String(a.failed)} failed`,
        ],
      ],
      errors: recentProblems(),
      now: Date.now(),
    });
    await clipboard.writeText(text);
    notify({ level: 'info', messageKey: 'notice.diagnostics.reportCopied' });
  });

  registerIpc({
    'portability.state': () =>
      ok({
        portable: portable && {
          name: basename(portable.folder) || portable.folder,
          path: displayPath(portable.folder),
          readOnly: portable.readOnly,
          network: portable.network,
        },
        watch: watchFolders.state(),
        sync: deviceSync.state(),
        manifest: manifestState.state(),
      }),
    'remote.status': async () =>
      remote ? ok(await remote.status()) : err('REMOTE_UNAVAILABLE', 'error.remote.listenFailed'),
    'app.info': () => ok(appInfo()),
    // The mini player dispatches as `mini`, whatever it claims (ADR-314).
    'commands.dispatch': (input, { kind }) =>
      dispatch(input.id, input.args, kind === 'mini' ? 'mini' : input.origin),
    // Hidden settings hold paths and never cross to a renderer (ADR-032, ADR-095).
    'settings.getAll': () =>
      ok(
        Object.fromEntries(
          Object.entries(settings.getAll()).filter(([id]) => !settingById.get(id)?.hidden),
        ),
      ),
    'settings.set': (input) =>
      settingById.get(input.id)?.hidden
        ? err('SETTING_UNKNOWN', 'error.setting.unknown')
        : settings.set(input.id, input.value),
    'settings.reset': (input) =>
      settingById.get(input.id)?.hidden
        ? err('SETTING_UNKNOWN', 'error.setting.unknown')
        : settings.reset(input.id),
    'profiles.get': async () => ok(await profileList.view()),
    // Files and folders dropped on the window: asked about natively first (ADR-334).
    'drop.files': ({ paths }) =>
      handleDrop(paths, {
        confirm,
        addFolder: (path) => lib.addFolder(path),
        readPlaylist: (path) => imports.readFile(path),
        displayPath,
        notify,
      }),
    'tools.status': async () => ok(await tools.status()),
    'themes.list': async () => {
      await themesLoaded;
      return ok({ themes: shownThemes(userThemes.list()) });
    },
    'downloads.list': () => ok(downloads.list()),
    'downloads.log': (of) => ok({ lines: downloads.log(of) }),
    'about.licenses': () => {
      const file = app.isPackaged
        ? join(process.resourcesPath, 'licenses/third-party.json')
        : join(import.meta.dirname, '../../resources/licenses/third-party.json');
      try {
        return ok(NoticesSchema.parse(JSON.parse(readFileSync(file, 'utf8'))));
      } catch (e) {
        log.error('license notices unreadable', e);
        return err('LICENSES_MISSING', 'error.about.licensesMissing');
      }
    },
    'diagnostics.get': () => ok(diagnostics()),
    'privacy.get': async () => {
      const lan = remote ? await remote.status() : null;
      const seen = Math.max(0, ...(lan?.devices ?? []).map((d) => d.lastSeenAt ?? 0));
      const tried = (await updates.lastTry()) ?? 0;
      return ok({
        integrations: integrationStates((id) => settings.get(id)).map((i) => ({
          id: i.id,
          nameKey: i.nameKey,
          sendsKey: i.sendsKey,
          available: i.available,
          on: i.on,
          lastUsed: lastUsed[i.id] ?? null,
        })),
        // The network services, each with its switch and its last request (ADR-544).
        online: NETWORK_SERVICES.map((s) => ({
          id: s.id,
          ...serviceText(s),
          on:
            s.id === 'spotify'
              ? spotify.status().state === 'connected'
              : s.id === 'remote'
                ? lan?.running != null
                : // Deezer has no switch or account: it reads a playlist only when one is pasted.
                  'setting' in s && settings.get(s.setting),
          lastUsed:
            Math.max(
              lastContact(sqlite, s.purposes, 'host' in s ? s.host : undefined) ?? 0,
              s.id === 'updates' ? tried : s.id === 'remote' ? seen : 0,
            ) || null,
        })),
        localSources: settings.get('network.allowLocalSources'),
        ...netActivity(sqlite, ACTIVITY_SHOWN),
      });
    },
    'updates.get': async () => ok(await updates.view()),
    'output.devices': async ({ devices }) => {
      await output.reported(devices);
      return ok({});
    },
    'output.get': () => ok(output.view()),
    'player.snapshot': () => ok(player.snapshot()),
    'player.report': (input) => {
      player.report(input);
      return ok({});
    },
    'player.mediaAction': (input) => {
      const { id, args } = mediaCommand(input);
      const origin = mediaOrigin(process.platform);
      log.info('os media action', input.action, id, origin);
      return dispatch(id, args, origin);
    },
    'library.trackSummaries': (input) => ok({ tracks: trackSummaries(sqlite, input.ids) }),
    'library.roots': () => ok(lib.roots()),
    'library.issues': ({ offset, limit }) => ok(lib.issues(offset, limit)),
    'library.list': async ({ source }) =>
      ok(
        source.kind === 'all' && source.groups && ALBUM_SORTS.has(source.sort.by)
          ? reader.songsByAlbum(source.sort)
          : {
              // A smart playlist's rules run on the worker (ADR-465); everything else is quick.
              ids:
                source.kind === 'playlist' && playlists.smart(source.id)
                  ? ((await reads.smartTracks(source.id, Date.now())) ?? [])
                  : reader.list(source),
            },
      ),
    'library.rows': ({ ids }) => ok({ rows: reader.rows(ids) }),
    'library.find': ({ ids, by, text }) => ok({ id: reader.find(ids, by, text) }),
    'library.albums': () => ok({ albums: reader.albums() }),
    'library.album': ({ id }) => ok({ album: reader.album(id) }),
    'library.artists': () => ok({ artists: reader.artists() }),
    'library.artist': ({ id }) => ok({ artist: reader.artist(id) }),
    'library.genres': () => ok({ genres: reader.genres() }),
    'library.folders': () => ok({ roots: reader.folders() }),
    'library.search': ({ query }) => ok(reader.search(query)),
    'player.upNext': ({ section, offset, limit }) => ok(player.upNext(section, offset, limit)),
    'playlists.list': async () => ok({ playlists: await playlists.list() }),
    'playlists.get': async ({ id }) => ok({ playlist: await playlists.get(id) }),
    'playlists.link': ({ id }) => ok({ link: linked.info(id) }),
    'tracks.provenance': ({ id }) =>
      ok({ sources: linked.provenance(id), query: linked.query(id) }),
    'playlists.preview': async ({ rules }) => ok({ count: await playlists.preview(rules) }),
    'imports.list': () => ok({ sessions: imports.list(), draft: imports.draft() }),
    'review.list': ({ session }) => ok(review.list(session)),
    'review.item': ({ id }) => ok({ item: review.item(id) }),
    'review.thumbs': async ({ id }) => ok({ thumbs: await review.thumbs(id) }),
    'doctor.summary': () => doctor.summary(),
    'doctor.findings': ({ check }) => doctor.findings(check),
    'doctor.spectrum': async ({ trackId }) => ok(await doctor.spectrum(trackId)),
    'lyrics.get': ({ trackId }) => ok(lyrics.get(trackId)),
    'waveform.get': ({ trackId }) => ok(waveforms.get(trackId)),
    'stats.get': async ({ period }) => ok(await reads.stats(period, Date.now())),
    'rewind.get': async ({ year }) => ok(await reads.rewind(year, Date.now())),
    'history.list': () => ok(historyService.state()),
    'scrobble.status': () => ok(scrobbles.status()),
    'scrobble.signIn': (input) => scrobbles.signIn(input),
    'spotify.status': () => ok(spotify.status()),
    'spotify.signIn': (input) => spotify.signIn(input),
    'spotify.playlists': () => spotify.playlists(),
    'listenbrainz.playlists': () => sources.listenbrainzPlaylists(),
    'tags.load': async ({ ids, albums }) =>
      ok({ tracks: tagEditor.load(ids, albums), acoustid: await tagEditor.autoTagState() }),
    'tags.lookup': async ({ items }) => {
      const r = await tagEditor.lookup(items);
      return r.ok ? ok({ proposals: r.value }) : r;
    },
    'covers.done': (result) => {
      coverDecoded(result);
      return ok({});
    },
    'art.done': (result) => {
      answered('art.square', result);
      return ok({});
    },
    'swatches.done': (result) => {
      answered('covers.swatches', result);
      return ok({});
    },
    'rewind.done': (result) => {
      answered('rewind.render', result);
      return ok({});
    },
    'covers.palette': async ({ hash }) => ok({ swatches: await coverPalette(hash) }),
    'desktopPalette.get': () =>
      ok(desktopPalette?.view() ?? { name: null, colors: {}, problem: null }),
    'customCss.get': () => ok(safeMode ? safeCss() : (userCss?.view() ?? NO_USER_CSS)),
  });

  setDispatchTransport({ forward, showUi });
  onMainCommand('window.show', async () => {
    await showUi();
  });
  onMainCommand('view.toggleRemainingTime', () =>
    settings.set('layout.showRemainingTime', !settings.get('layout.showRemainingTime')),
  );
  onMainCommand('view.setTheme', ({ id }) =>
    userThemes.get(id)
      ? settings.set('appearance.theme', id)
      : err('THEME_UNKNOWN', 'error.theme.unknown'),
  );
  registerThemeCommands(userThemes, confirm);
  registerSkinCommands();
  // A classic skin whose copy isn't there, as after a restore (backups leave skins out): none.
  const classicSkin = settings.get('appearance.classicSkin');
  if (classicSkin !== null && !(await hasSkin(skinsDir(), classicSkin)))
    await settings.set('appearance.classicSkin', null);
  registerProfileCommands(profileList, confirm);
  // Backups (phase-5 §5.7): settings, profile and the full archive, through native dialogs.
  const backupFilter = (kind: 'settings' | 'archive') =>
    kind === 'settings'
      ? { name: t('backup.settingsFilter'), extensions: ['json'] }
      : { name: t('backup.archiveFilter'), extensions: [BACKUP_EXT.slice(1)] };
  createBackups({
    sqlite,
    settings,
    userData,
    appVersion: APP_VERSION,
    schemaVersion: APP_SCHEMA_VERSION,
    themes: () => userThemes.list().map((x) => x.id),
    exportTheme: (id, dest) => userThemes.exportPack(id, dest),
    // Every profile (6.6): the one in use from memory, the others from their files.
    profiles: async () => {
      const { active, names } = await profileList.view();
      return Promise.all(
        names.map(async (name) => ({
          name,
          values:
            name === active
              ? settings.snapshot('profile')
              : await jsonFileBackend(profileFile(profilesDir, name)).load(),
        })),
      );
    },
    portable: portable !== null,
    saveFile: async (name, kind) => {
      const ui = getWindow('ui');
      const opts = {
        defaultPath: join(app.getPath('documents'), name),
        filters: [backupFilter(kind)],
        properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const],
      };
      const r = ui ? await dialog.showSaveDialog(ui, opts) : await dialog.showSaveDialog(opts);
      return r.canceled || !r.filePath ? null : r.filePath;
    },
    openFile: async (kind) => {
      const ui = getWindow('ui');
      const opts = { properties: ['openFile' as const], filters: [backupFilter(kind)] };
      const r = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    confirm,
    notify,
    restart: () => {
      restart(safeMode);
    },
  });
  // Rewind's cards as PNGs (phase-7 §7.6, ADR-515): the tasks window draws them, the router has
  // checked each is a PNG, and they are written new into the folder the user picks. Nothing here
  // decodes them, and nothing goes over the network.
  onMainCommand('rewind.export', async ({ year }) => {
    const ui = getWindow('ui');
    const opts = {
      title: t('rewind.exportTitle'),
      defaultPath: app.getPath('pictures'),
      properties: ['openDirectory' as const, 'createDirectory' as const],
    };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const dir = picked.canceled ? undefined : picked.filePaths[0];
    if (dir === undefined) return ok({});
    const data = await reads.rewind(year, Date.now());
    const drawn = await drawRewind(data);
    if (!drawn.ok) {
      notify({ level: 'error', messageKey: 'error.rewind.draw' });
      return err('REWIND_DRAW', 'error.rewind.draw');
    }
    try {
      const names = await saveRewindCards(dir, data.year, drawn.cards);
      notify({
        level: 'info',
        messageKey: 'notice.rewind.saved',
        params: { count: names.length, folder: displayPath(dir) },
      });
      return ok({});
    } catch (e) {
      log.warn('Rewind images not saved', e);
      notify({ level: 'error', messageKey: 'error.rewind.save' });
      return err('REWIND_SAVE', 'error.rewind.save');
    }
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
  onMainCommand('app.leaveSafeMode', () => {
    if (safeMode) restart(false);
  });
  onMainCommand('app.restart', () => {
    restart(safeMode);
  });
  registerLayoutCommands(settings, (id) => playlists.has(id));
  onMainCommand('mini.toggle', () => {
    const mini = getWindow('mini');
    if (mini) mini.close();
    else openMini();
    desktop?.refresh();
  });
  onMainCommand('mini.setLayout', ({ layout }) => settings.set('mini.layout', layout));
  // The now-playing file's folder (phase-5 §5.6, ADR-364), kept as its real path; never one
  // inside a library folder, where cover.jpg would be read as album art.
  onMainCommand('integrations.chooseNowPlayingFolder', async () => {
    const current = settings.get('integrations.nowPlayingFolder');
    const ui = getWindow('ui');
    const opts = {
      properties: ['openDirectory' as const, 'createDirectory' as const],
      ...(current ? { defaultPath: current } : {}),
    };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const dir = picked.canceled ? undefined : picked.filePaths[0];
    const real = dir === undefined ? null : await realpath(dir).catch(() => null);
    let inLibrary = false;
    for (const r of real === null ? [] : roots.active()) {
      const root = await realpath(r.path).catch(() => r.path);
      if (real === root || (real !== null && isInside(real, root))) inLibrary = true;
    }
    if (inLibrary) notify({ level: 'warning', messageKey: 'notice.nowPlaying.inLibrary' });
    if (real === null || inLibrary)
      return current === null ? settings.set('integrations.nowPlayingFile', false) : ok({});
    const saved = await settings.set('integrations.nowPlayingFolder', real);
    if (!saved.ok) return saved;
    return settings.set('integrations.nowPlayingFile', true);
  });

  // `nusic --status` reads what plays from a file (phase-5 §5.3, ADR-332).
  const statusFile = jsonFile(statusPath, StatusFileSchema);
  const writeStatus = statusWriter((st) => {
    statusFile.write(st);
  });
  // Integrations (phase-5 §5.6), each off until turned on in Settings › Integrations. Covers
  // reach them as JPEGs the tasks window encodes: cover.jpg, and a file the notification service
  // reads (ADR-363). Main decodes none.
  const { coversDir } = place;
  const presence = presenceFor(
    DISCORD_APP_ID,
    ipcPaths(process.platform, process.env),
    logger('discord'),
    // Discord's local IPC skips the net client, but what it gets reaches Discord's servers.
    (bytes) => {
      recordNet({
        at: Date.now(),
        host: 'discord-ipc',
        purpose: 'discord',
        bytesOut: bytes,
        bytesIn: 0,
        status: null,
      });
      used('discord');
    },
  );
  const nowPlayingFile = nowPlayingWriter({
    folder: () => settings.get('integrations.nowPlayingFolder'),
    jpeg: async (hash) => {
      const file = coverFile(coversDir, hash, '.1024.webp');
      const r = file === null ? null : await squareArt(await readFile(file));
      return r?.ok ? r.bytes : null;
    },
    problem: (p) => {
      notify({ level: 'warning', messageKey: `notice.nowPlaying.${p}` });
    },
    log,
  });
  const notifier = systemNotifier({
    platform: process.platform,
    appName: APP_NAME,
    desktopEntry: APP_SLUG,
    artUrl: notificationArt(join(userData, 'cache', 'notify'), async (hash) => {
      const file = coverFile(coversDir, hash, '.256.webp');
      const r = file === null ? null : await squareArt(await readFile(file));
      return r?.ok ? r.bytes : null;
    }),
    current: () => player.currentTrack,
    open: () => void dispatch('window.show', {}, 'tray'),
    busNotify: (n) => desktopNotify(sessionBusPath(process.env), process.getuid?.() ?? 0, n),
  });
  const integrations = createIntegrations({
    on: (id) => settings.get(id),
    presence,
    notify:
      notifier &&
      ((n) => {
        used('notifications');
        notifier(n);
      }),
    focused: () => BrowserWindow.getFocusedWindow() !== null,
    file: {
      write: (content, art) => {
        used('nowPlayingFile');
        nowPlayingFile.write(content, art);
      },
      reset: () => {
        nowPlayingFile.reset();
      },
    },
    now: Date.now,
  });
  integrationsSetting = (id) => {
    integrations.settingChanged(id);
    // Turned on with no folder yet: ask for one (canceling turns it off again).
    if (
      id === 'integrations.nowPlayingFile' &&
      settings.get(id) &&
      settings.get('integrations.nowPlayingFolder') === null
    )
      void dispatch('integrations.chooseNowPlayingFolder', {}, 'menu');
  };
  app.on('will-quit', () => {
    presence?.close();
    nowPlayingFile.stoppedSync(Date.now());
  });
  // The LAN remote and party mode (phase-5 §5.5, security.md §6): off until turned on, each time.
  let page: Promise<ReadonlyMap<string, PageFile>> | null = null;
  const lanRemote = createRemote({
    secrets,
    settings: {
      address: () => settings.get('remote.address'),
      port: () => settings.get('remote.port'),
      autoOffHours: () => settings.get('remote.autoOffHours'),
      autoApprove: () => settings.get('remote.partyAutoApprove'),
      requestsPerHour: () => settings.get('remote.partyRequestsPerHour'),
      voting: () => settings.get('remote.partyVoting'),
    },
    interfaces: () => ipv4Interfaces(networkInterfaces()),
    page: () =>
      (page ??= loadPage(join(import.meta.dirname, '../renderer')).catch((e: unknown) => {
        page = null; // try again next time
        throw e;
      })),
    // The raw strings, plural forms included; the page fills in {{count}} itself.
    strings: () =>
      Object.fromEntries(
        Object.entries(
          (i18n.getResource(i18n.language, 'translation', STRINGS_NS) ??
            i18n.getResource('en', 'translation', STRINGS_NS) ??
            {}) as Record<string, unknown>,
        ).map(([k, v]) => [k, String(v).replaceAll('{{app}}', APP_NAME)]),
      ),
    tracks: (ids) =>
      trackSummaries(sqlite, ids).map(({ id, title, artist, album, art, durationMs }) => ({
        id,
        title,
        artist,
        album,
        art,
        durationMs,
      })),
    search: (q) => reader.search(q, true).tracks,
    art: async (hash, size) => {
      const target = lib.resolveArt(`${hash}/${String(size)}`);
      return target ? readFile(target.path).catch(() => null) : null;
    },
    dispatch,
    playing: () => {
      const s = player.snapshot();
      return {
        trackId: player.currentTrack,
        playing: player.playing,
        position: player.position(),
        upNext: [...s.manual, ...s.upcoming].map((e) => e.trackId).filter((id) => id > 0),
      };
    },
    enqueue: (ids) => {
      player.enqueue(ids, false);
    },
    // Native, so no theme can restyle or hide them (security.md §7, ADR-415). Cancel is the default.
    ask: async (q) => {
      const ui = getWindow('ui');
      const words =
        q.kind === 'enable'
          ? {
              message: t('dialog.remoteEnable.message'),
              detail: t('dialog.remoteEnable.detail', { ...q }),
              yes: t('dialog.remoteEnable.yes'),
            }
          : {
              message: t(`dialog.remotePair.${q.role}.message`),
              detail: t(`dialog.remotePair.${q.role}.detail`),
              yes: t('dialog.remotePair.yes'),
            };
      const opts = {
        type: 'warning' as const,
        message: words.message,
        detail: words.detail,
        buttons: [words.yes, t('dialog.cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      };
      const r = ui ? await dialog.showMessageBox(ui, opts) : await dialog.showMessageBox(opts);
      return r.response === 0;
    },
    changed: () => {
      if (ready.has('ui')) emit('remote.changed', {});
    },
    pairing: (p) => {
      emit('remote.pairing', p);
    },
    notify,
    log: logger('remote'),
    now: Date.now,
    schedule: (ms, fn) => {
      const timer = setTimeout(fn, ms);
      return () => {
        clearTimeout(timer);
      };
    },
  });
  remote = lanRemote;
  registerRemoteCommands(lanRemote);
  app.on('will-quit', () => {
    void lanRemote.stop();
  });
  // The tray, launch at login, the taskbar and global keys (phase-5 §5.1).
  desktop = createDesktop({
    settings,
    run: (id, origin, args = {}) => void dispatch(id, args, origin),
    // Asked on every change of track, state or library: the status file follows too.
    nowPlaying: (): NowPlaying => {
      const id = player.currentTrack;
      if (id !== null && summary?.id !== id) {
        const s = trackSummaries(sqlite, [id])[0];
        summary = s
          ? {
              id,
              title: s.title,
              artist: s.artist,
              album: s.album || null,
              art: s.art,
              titleIsFileName: titleIsFileName(sqlite, id),
              duration: (s.durationMs ?? 0) / 1000,
            }
          : null;
      }
      const known = id !== null && summary?.id === id ? summary : null;
      const np = {
        trackId: id,
        playing: player.playing,
        title: known?.title ?? null,
        artist: known?.artist || null,
        position: player.position(),
        duration: known?.duration ?? 0,
      };
      writeStatus(np, Date.now());
      integrations.update({
        ...np,
        album: known?.album ?? null,
        art: known?.art ?? null,
        titleIsFileName: known?.titleIsFileName ?? true,
      });
      return np;
    },
    ui: () => getWindow('ui'),
    miniOpen: () => getWindow('mini') !== undefined,
    profiles: () => profileView,
    notify,
    probeHost: trayHostProbe(),
  });
  const shell = desktop;
  app.on('will-quit', () => {
    shell.stop();
  });
  // Start minimized needs to know whether a tray is there to come back from. Otherwise the
  // window doesn't wait for the bus; the tray comes once the answer does.
  const probed = shell.probe();
  if (settings.get('window.startMinimized')) await probed;

  if (smokeTest) {
    setTimeout(() => {
      process.stderr.write('smoke test: windows did not load within 30 s\n');
      app.exit(1);
    }, 30_000).unref();
  }

  // First run or not (ADR-511), once everything a setting change reaches exists.
  await settleOnboarding(
    settings,
    sqlite
      .prepare('SELECT EXISTS (SELECT 1 FROM library_roots WHERE removed_at IS NULL)')
      .pluck()
      .get() === 1,
  );
  watchEngine(
    () => {
      const engine = createEngineWindow(output.sinkId());
      track('engine', engine);
      engineDue = false;
      return engine;
    },
    ({ inARow, gaveUp }) => {
      // Until the next engine loads, its commands wait for it (S1-1); after the last, none comes.
      ready.delete('engine');
      engineDue = !gaveUp;
      if (gaveUp) pending.engine.length = 0;
      player.engineGone(inARow > 1);
      if (gaveUp) notify({ level: 'error', messageKey: 'notice.engine.gaveUp' });
      else if (inARow === 2) notify({ level: 'error', messageKey: 'notice.engine.crashed' });
    },
  );
  openUi(shell.startMode());
  log.info('windows created');
  await probed;
  await shell.start();
  // Test hook: E2E opens the on-demand tasks window to assert its preferences and CSP.
  if (FLAVOR !== 'release' && process.env.NUSIC_E2E_TASKS) {
    tasksWindow().catch(() => undefined);
  }
  await whenReady('ui');
  setTimeout(() => {
    launches.finished();
  }, LAUNCH_SETTLED_MS).unref();
  profileList.startSchedule();
  library.start();
  // Watch folders offer what arrived while Nusic was closed (phase-5 §5.4).
  rmSync(watchStaging, { recursive: true, force: true });
  void watchFolders.start();
  void imports.resume(); // an import the last run didn't finish
  linked.start();
  tools
    .start()
    .catch((e: unknown) => {
      log.error('tool manager failed to start', e);
    })
    .finally(() => {
      toolsUp = true;
      checkFfmpeg();
      analysisQueue.toolsChanged();
      toolsStarted();
    });
  // This launch's own arguments; it shows the window itself, unless it starts minimized.
  await runActions(parseArgv(process.argv, process.cwd()), false);
}

/** The UI window's chrome as it was made (ADR-425); the page shows a change as waiting. */
let madeChrome: Chrome = chromeOf('custom', 'solid', ['solid', 'artBlur']);

function openUi(mode: Parameters<typeof createUiWindow>[1] = 'normal'): BrowserWindow {
  madeChrome = chromeOf(
    settings.get('window.titlebar'),
    settings.get('window.backdrop'),
    backdropsHere(
      process.platform,
      osRelease(),
      process.env,
      app.commandLine.getSwitchValue('ozone-platform'),
    ),
  );
  const ui = createUiWindow(madeChrome, mode);
  // The UI scale is the page's zoom, set on every load (ADR-424).
  ui.webContents.on('did-finish-load', () => {
    ui.webContents.setZoomFactor(settings.get('window.uiScale') / 100);
  });
  track('ui', ui);
  watchUi(ui);
  listenForShift(ui);
  // Close to tray (phase-5 §5.1): only with a tray to come back from (ADR-311).
  ui.on('close', (e) => {
    if (quitting || !desktop?.canHide()) return;
    e.preventDefault();
    ui.hide();
  });
  ui.on('closed', () => {
    if (!quitting) app.quit();
  });
  // Windows ends a session (shut down, restart, sign out) without before-quit or will-quit, and
  // may end the process once this returns: quitting here runs before-quit's synchronous part
  // (the listen recorded, the deck saved) before that (ADR-585). The hidden window doesn't
  // block it: close-to-tray only answers a close.
  ui.on('session-end', () => {
    sessionEnding = true;
    app.quit();
  });
  ui.on('focus', () => void checkClipboard());
  return ui;
}

/** The clipboard's text when the window last gained focus. */
let lastClipboard: string | null = null;

/**
 * The opt-in clipboard check (phase-5 §5.3, ADR-336): only as the window gains focus, never
 * polled or logged. A new link waits in the import sheet like a deep link's.
 */
async function checkClipboard(): Promise<void> {
  if (!settings.get('import.clipboard')) return;
  const text = await clipboard.readText().catch(() => '');
  const url = clipboardLink(text, lastClipboard);
  lastClipboard = text;
  if (url !== null)
    await runActions([{ id: 'import.openSheet', args: { url }, origin: 'clipboard' }], false);
}

/** The mini player: a sandboxed renderer like the UI, with its own preload and port. */
function openMini(): BrowserWindow {
  const mini = createMiniWindow(
    settings.get('mini.layout'),
    settings.get('mini.alwaysOnTop'),
    settings.get('window.uiScale') / 100,
  );
  track('mini', mini);
  watchUi(mini);
  mini.on('closed', () => {
    ready.delete('mini');
    desktop?.refresh();
  });
  return mini;
}

/** A layout or on-top change applies to an open mini player at once. */
function miniSetting(id: string): void {
  // The zoom is the origin's, so the mini player's content scales with the UI's (ADR-424).
  if (id === 'window.uiScale') getWindow('ui')?.webContents.setZoomFactor(settings.get(id) / 100);
  const mini = getWindow('mini');
  if (!mini) return;
  if (id === 'mini.layout' || id === 'window.uiScale') {
    const { width, height } = miniSize(
      settings.get('mini.layout'),
      settings.get('window.uiScale') / 100,
    );
    mini.setContentSize(width, height);
  }
  if (id === 'mini.alwaysOnTop') mini.setAlwaysOnTop(settings.get('mini.alwaysOnTop'));
}

/**
 * Where a tray needs a StatusNotifierItem host (Linux), how to look for one. Test builds may
 * simulate one being there or not with NUSIC_TEST_TRAY_HOST (phase-5 exit criteria).
 */
function trayHostProbe(): (() => Promise<boolean>) | null {
  const simulated = FLAVOR !== 'release' ? process.env.NUSIC_TEST_TRAY_HOST : undefined;
  if (simulated === '0' || simulated === '1') return () => Promise.resolve(simulated === '1');
  if (process.platform !== 'linux') return null;
  return () => statusNotifierHost(sessionBusPath(process.env), process.getuid?.() ?? 0);
}

function track(kind: 'ui' | 'engine' | 'mini', win: BrowserWindow): void {
  const wc = win.webContents;
  // A window tracked here hasn't loaded yet, and its first did-start-navigation fired inside
  // loadURL, before this listener: a predecessor's readiness must not pass to it (audit S1-1).
  ready.delete(kind);
  // A new document (load, reload, crash recovery) is not ready until it finishes loading.
  // Hash routing is same-document and must not clear readiness.
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) ready.delete(kind);
  });
  wc.on('did-finish-load', () => {
    ready.add(kind);
    // The engine gets its output chain and track before any queued transport command
    // (crash recovery, §10).
    if (kind === 'engine') {
      output.push();
      player.engineReady();
    }
    if (kind !== 'mini')
      for (const c of pending[kind].splice(0)) wc.send(EVENT_CHANNEL, 'commands.run', c);
    if (kind === 'ui') for (const n of notices.splice(0)) wc.send(EVENT_CHANNEL, 'app.notice', n);
    brokerEnginePort(kind);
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

/**
 * The engine talks to the UI and to the mini player over a MessagePort pair each, brokered by
 * main (architecture.md §4): a (re)loaded engine gets both, a (re)loaded peer its own.
 */
function brokerEnginePort(loaded: WindowKind): void {
  const engine = getWindow('engine');
  if (!engine || !ready.has('engine')) return;
  const peers =
    loaded === 'engine' ? (['ui', 'mini'] as const) : loaded === 'tasks' ? [] : [loaded];
  for (const peer of peers) {
    const win = getWindow(peer);
    if (!win || !ready.has(peer)) continue;
    const { port1, port2 } = new MessageChannelMain();
    engine.webContents.postMessage(PORT_CHANNEL, { peer }, [port1]);
    win.webContents.postMessage(PORT_CHANNEL, { peer: 'engine' }, [port2]);
  }
}

/** Imported classic skins: their copies in userData (ADR-496). */
const skinsDir = (): string => join(app.getPath('userData'), 'skins');

/** A Winamp skin from the open dialog becomes the classic skin (phase-7 §7.4, ADR-496). */
function registerSkinCommands(): void {
  // One import at a time: each removes the skins it replaces.
  let last: Promise<unknown> = Promise.resolve();
  onMainCommand('skin.import', () => {
    const run = last.then(importOne, importOne);
    last = run;
    return run;
  });
  async function importOne(): Promise<Result<Record<string, never>>> {
    const ui = getWindow('ui');
    const opts = {
      properties: ['openFile' as const],
      filters: [{ name: t('skin.filter'), extensions: [CLASSIC_SKIN_EXT.slice(1)] }],
    };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (file === undefined) return ok({});
    const r = await importSkin(file, skinsDir());
    if (!r.ok) {
      notify({ level: 'warning', messageKey: r.error.messageKey });
      return r;
    }
    const set = await settings.set('appearance.classicSkin', r.value);
    if (!set.ok) return set;
    await pruneSkins(skinsDir(), r.value).catch(() => undefined);
    // The file's name, as text: never a path.
    const name = basename(file, extname(file)).replace(/\p{C}/gu, '').slice(0, 100);
    notify({ level: 'info', messageKey: 'notice.skin.imported', params: { name } });
    return settings.set('appearance.skin', 'classic');
  }
}

/** The theme editor's and packs' commands (phase-6 §6.2, ADR-392). */
function registerThemeCommands(
  themes: Themes,
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>,
): void {
  const filters = [{ name: t('themeEditor.packFilter'), extensions: [THEME_PACK_EXT.slice(1)] }];
  const showing = (): string => {
    const id = settings.get('appearance.theme');
    return themes.get(id) ? id : DEFAULT_THEME;
  };
  /** The palette and menus don't show a command's failure; this says it. */
  const told = <T>(r: Result<T>): Result<T> => {
    if (!r.ok) notify({ level: 'warning', messageKey: r.error.messageKey });
    return r;
  };
  onMainCommand('theme.save', async ({ id, file }) => {
    const r = await themes.save(id, file);
    if (!r.ok) return r;
    notify({ level: 'info', messageKey: 'notice.theme.saved', params: { name: file.name } });
    return settings.set('appearance.theme', r.value);
  });
  onMainCommand('theme.import', async () => {
    const ui = getWindow('ui');
    const opts = { properties: ['openFile' as const], filters };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (file === undefined) return ok({});
    const r = await themes.importPack(file);
    if (!r.ok) return told(r);
    const name = themes.get(r.value)?.name ?? r.value;
    notify({ level: 'info', messageKey: 'notice.theme.imported', params: { name } });
    return settings.set('appearance.theme', r.value);
  });
  onMainCommand('theme.export', async ({ id = showing() }) => {
    const theme = themes.get(id);
    if (!theme) return err('THEME_UNKNOWN', 'error.theme.unknown');
    const ui = getWindow('ui');
    const opts = {
      defaultPath: join(app.getPath('documents'), `${id}${THEME_PACK_EXT}`),
      filters,
      properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const],
    };
    const picked = ui ? await dialog.showSaveDialog(ui, opts) : await dialog.showSaveDialog(opts);
    if (picked.canceled || !picked.filePath) return ok({});
    const r = await themes.exportPack(id, picked.filePath);
    if (r.ok)
      notify({ level: 'info', messageKey: 'notice.theme.exported', params: { name: theme.name } });
    return told(r);
  });
  onMainCommand('theme.delete', async ({ id = showing() }) => {
    if (!themes.isUser(id)) return told(err('THEME_BUILTIN', 'error.theme.builtin'));
    const name = themes.get(id)?.name ?? id;
    const yes = await confirm({
      message: t('dialog.deleteTheme.message', { name }),
      detail: t('dialog.deleteTheme.detail'),
      yes: t('dialog.deleteTheme.yes'),
    });
    if (!yes) return ok({});
    const r = await themes.remove(id);
    if (r.ok && settings.get('appearance.theme') === id)
      return settings.set('appearance.theme', DEFAULT_THEME);
    return told(r);
  });
  // Dynamic color (phase-6 §6.3).
  onMainCommand('view.setArtColor', ({ strength }) => {
    const id = showing();
    const { [id]: _was, ...others } = settings.stored('appearance.artColor');
    return settings.set(
      'appearance.artColor',
      strength === 'off' ? others : { ...others, [id]: strength },
    );
  });
  onMainCommand('theme.chooseDesktopPalette', async () => {
    if (safeMode) return told(err('SAFE_MODE', 'error.theme.safeMode'));
    const ui = getWindow('ui');
    const opts = {
      properties: ['openFile' as const],
      filters: [{ name: t('desktopPalette.filter'), extensions: ['json', 'toml'] }],
    };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (file === undefined || !desktopPalette) return ok({});
    const saved = await settings.set('appearance.desktopPaletteFile', file);
    if (!saved.ok) return saved;
    const view = await desktopPalette.watch(file);
    if (view.problem)
      notify({ level: 'warning', messageKey: `desktopPalette.problem.${view.problem}` });
    // Keep each role's key this file has; guess the others.
    const map = { ...settings.get('appearance.desktopPaletteMap') };
    const guess = guessMap(view.colors);
    for (const r of PALETTE_ROLES) {
      const key = map[r];
      if (key === null || !Object.hasOwn(view.colors, key)) map[r] = guess[r];
    }
    return settings.set('appearance.desktopPaletteMap', map);
  });
  onMainCommand('theme.stopDesktopPalette', async () => {
    await desktopPalette?.watch(null);
    return settings.set('appearance.desktopPaletteFile', null);
  });
  // The user's stylesheet (6.4). Stopping works in safe mode too: it is how a broken one is fixed.
  onMainCommand('theme.chooseCustomCss', async () => {
    if (safeMode) return told(err('SAFE_MODE', 'error.theme.safeMode'));
    const ui = getWindow('ui');
    const opts = {
      properties: ['openFile' as const],
      filters: [{ name: t('customCss.filter'), extensions: ['css'] }],
    };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (file === undefined) return ok({});
    const saved = await settings.set('appearance.customCssFile', file);
    if (saved.ok) await userCss?.watch(file);
    return saved;
  });
  onMainCommand('theme.stopCustomCss', async () => {
    await userCss?.watch(null);
    const saved = await settings.set('appearance.customCssFile', null);
    if (safeMode) emit('customCss.changed', safeCss());
    return saved;
  });
}

/** Profiles' commands (phase-6 §6.6, ADR-431): files through main's own dialogs. */
function registerProfileCommands(
  list: Profiles,
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>,
): void {
  const filters = [{ name: t('profiles.filter'), extensions: [PROFILE_EXT.slice(1)] }];
  const told = <T>(r: Result<T>): Result<T> => {
    if (!r.ok) notify({ level: 'warning', messageKey: r.error.messageKey });
    return r;
  };
  const inUse = async (): Promise<string> => (await list.view()).active;
  onMainCommand('profile.switch', async ({ name }) => told(await list.switchTo(name)));
  onMainCommand('profile.create', async ({ name }) => told(await list.create(name)));
  onMainCommand('profile.delete', async ({ name }) => {
    const target = name ?? (await inUse());
    if (target === DEFAULT_PROFILE) return told(err('PROFILE_DEFAULT', 'error.profile.default'));
    const yes = await confirm({
      message: t('dialog.deleteProfile.message', { name: target }),
      detail: t('dialog.deleteProfile.detail'),
      yes: t('dialog.deleteProfile.yes'),
    });
    return yes ? told(await list.remove(target)) : ok({});
  });
  onMainCommand('profile.import', async () => {
    const ui = getWindow('ui');
    const opts = { properties: ['openFile' as const], filters };
    const picked = ui ? await dialog.showOpenDialog(ui, opts) : await dialog.showOpenDialog(opts);
    const file = picked.canceled ? undefined : picked.filePaths[0];
    if (file === undefined) return ok({});
    const r = await list.importFile(file);
    if (!r.ok) return told(r);
    notify({ level: 'info', messageKey: 'notice.profile.imported', params: r.value });
    return ok({});
  });
  onMainCommand('profile.export', async ({ name }) => {
    const target = name ?? (await inUse());
    const ui = getWindow('ui');
    const opts = {
      defaultPath: join(app.getPath('documents'), `${profileLabel(target)}${PROFILE_EXT}`),
      filters,
      properties: ['showOverwriteConfirmation' as const, 'createDirectory' as const],
    };
    const picked = ui ? await dialog.showSaveDialog(ui, opts) : await dialog.showSaveDialog(opts);
    if (picked.canceled || !picked.filePath) return ok({});
    const r = await list.exportTo(target, picked.filePath);
    if (r.ok)
      notify({ level: 'info', messageKey: 'notice.profile.exported', params: { name: target } });
    return told(r);
  });
}

/**
 * The crash offer (architecture.md §10): native, before any window, so nothing broken can hide
 * it. Test builds may answer it with NUSIC_TEST_SAFE_OFFER (`yes` or `no`).
 */
async function offerSafeMode(crashes: number): Promise<boolean> {
  const answer = FLAVOR !== 'release' ? process.env.NUSIC_TEST_SAFE_OFFER : undefined;
  if (answer === 'yes' || answer === 'no') return answer === 'yes';
  const r = await dialog.showMessageBox({
    type: 'warning',
    message: t('safeMode.offer.message', { count: crashes }),
    detail: t('safeMode.offer.detail'),
    buttons: [t('safeMode.offer.yes'), t('safeMode.offer.no')],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
  });
  return r.response === 0;
}

/**
 * Holding Shift at startup offers safe mode (phase-6 §6.4, ADR-414): a Shift key press the window
 * sees from its creation until shortly after it first loads. Windows repeats a held Shift; Linux
 * doesn't, and a key held before the window had focus isn't reported, so there it is pressed as
 * the window appears.
 */
function listenForShift(ui: BrowserWindow): void {
  if (safeMode || shiftHeard) return;
  shiftHeard = true;
  const wc = ui.webContents;
  const onInput = (_e: Electron.Event, input: Electron.Input): void => {
    // Shift on its own: not the start of a shortcut such as Ctrl+Shift+P.
    if (
      input.type !== 'keyDown' ||
      input.key !== 'Shift' ||
      input.control ||
      input.alt ||
      input.meta
    )
      return;
    stop();
    void dialog
      .showMessageBox(ui, {
        type: 'question',
        message: t('safeMode.shift.message'),
        detail: t('safeMode.shift.detail'),
        buttons: [t('safeMode.shift.yes'), t('dialog.cancel')],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      })
      .then((r) => {
        if (r.response === 0) restart(true);
      });
  };
  const stop = (): void => {
    wc.off('before-input-event', onInput);
  };
  wc.on('before-input-event', onInput);
  wc.once('did-finish-load', () => {
    setTimeout(stop, SHIFT_WINDOW_MS).unref();
  });
}

/**
 * In safe mode no stylesheet loads, but its name is still sent, so the menu can offer to stop it.
 */
function safeCss(): UserCss {
  const file = settings.stored('appearance.customCssFile');
  return { ...NO_USER_CSS, name: file === null ? null : basename(file) };
}

/**
 * Restarts into safe mode or out of it, keeping this launch's other arguments, through what
 * started it: an AppImage or portable .exe, not the copy unpacked for this run.
 */
function restart(safe: boolean): void {
  const [execPath] = launchCommandHere();
  app.relaunch({ args: relaunchArgs(process.argv, safe), ...(execPath ? { execPath } : {}) });
  app.quit();
}

/** Shows a notice in the UI now, or as soon as it has loaded. */
function notify(n: EventPayload<'app.notice'>): void {
  if (ready.has('ui')) emit('app.notice', n);
  else notices.push(n);
}

function forward(target: 'engine' | 'ui', id: string, args: unknown): boolean {
  const win = getWindow(target);
  // A crashed engine's successor may be waiting out its backoff (ADR-584): the command waits too.
  if (!win && !(target === 'engine' && engineDue)) return false;
  if (win && ready.has(target)) win.webContents.send(EVENT_CHANNEL, 'commands.run', { id, args });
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

async function runActions(actions: CliAction[], raise: boolean): Promise<void> {
  for (const a of actions) {
    const url = a.id === 'import.openSheet' ? (a.args as { url?: unknown }).url : undefined;
    // Kept as screened, so the same link spelled differently is still from outside (ADR-131).
    const screened = typeof url === 'string' ? screenUrl(url, true) : null;
    if (screened?.ok) outsideUrls.add(screened.value.href);
    const r = await dispatch(a.id, a.args, a.origin);
    if (!r.ok) log.warn('argv command refused', a.id, r.error.code);
  }
  if (raise && actions.length === 0 && ready.has('ui')) await showUi();
}

/**
 * Test hook (ADR-114): E2E sets NUSIC_TEST_SPACING_MS so queued downloads start that many
 * milliseconds apart instead of 5–10 s. Release builds ignore it.
 */
function testSpacing(): { spacing?: { minMs: number; maxMs: number } } {
  const ms = Number(process.env.NUSIC_TEST_SPACING_MS);
  return FLAVOR !== 'release' && Number.isFinite(ms) && ms >= 0
    ? { spacing: { minMs: ms, maxMs: ms } }
    : {};
}

function mediaResolver(): MediaResolver {
  const fixtures = process.env.NUSIC_FIXTURE_DIR;
  const tracks: MediaResolver =
    FLAVOR !== 'release' && fixtures
      ? fixtureResolver(fixtures)
      : (_kind, id) => library?.resolveTrack(id) ?? null;
  // Library tracks by database ID and cover thumbnails by hash; the handler realpaths and
  // checks containment in the library root or userData/covers.
  return async (kind, id) => {
    if (kind === 'track') {
      // A format Chromium can't decode is served from its transcode (phase-4 §4.4).
      const target = await tracks(kind, id);
      return target && fallback && /^\d+$/.test(id) ? fallback.serve(Number(id), target) : target;
    }
    if (kind === 'art') return library?.resolveArt(id) ?? null;
    if (kind === 'thumb') return downloadsThumb(id);
    if (kind === 'preview') return downloadsClip(id);
    if (kind === 'spectrum') return doctorSpectrum(id);
    if (kind === 'theme') {
      const [theme = '', slot = ''] = id.split('/');
      return themes?.asset(theme, slot) ?? null;
    }
    return null;
  };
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
