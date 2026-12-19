// Installing app updates (phase-5 §5.7, ADR-521–523). electron-updater installs AppImage and NSIS
// updates, but never touches the network itself: it is handed the release's metadata, read here
// through the net client, and an executor whose one method downloads through the net client and
// checks the file's SHA-512 against that metadata. Anything else it might try has no method to
// call, so it fails closed. electron-updater loads only when an update is to be downloaded.
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { rm, statfs } from 'node:fs/promises';
import type { AppImageUpdater, NsisUpdater, UpdateInfo } from 'electron-updater';
import type { ProviderRuntimeOptions } from 'electron-updater/out/providers/Provider.js';
import { z } from 'zod';
import { APP_NAME, REPO_URL } from '../shared/constants';
import { err, ok, type Result } from '../shared/result';
import type { NetClient } from './net/client';
import { logger } from './util/logger';

const log = logger('updates');

/** An installer bigger than this is refused before a byte is written. */
export const MAX_UPDATE_BYTES = 1024 * 1024 * 1024;
const Sha512 = z.string().regex(/^[A-Za-z0-9+/]{86}==$/);
/** A file in the release: a plain name, never a path or a URL. */
const AssetName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
/**
 * What Nusic takes from electron-builder's latest*.yml (ADR-522): the version and each file's
 * name, SHA-512 and size. Web-installer packages, elevation, staged rollouts and minimum OS
 * versions are dropped, so electron-updater never acts on them.
 */
export const ReleaseInfoSchema = z.object({
  version: z.string().max(50),
  files: z
    .array(
      z.object({
        url: AssetName,
        sha512: Sha512,
        size: z.number().int().positive().max(MAX_UPDATE_BYTES),
      }),
    )
    .min(1)
    .max(20),
});
export type ReleaseInfo = z.output<typeof ReleaseInfoSchema>;

/** Net failures that pass: the next hourly try goes ahead without telling the user. */
export const TRANSIENT = new Set(['NET_OFFLINE', 'NET_TIMEOUT', 'NET_FAILED', 'NET_RATE_LIMITED']);

export interface Installer {
  /** The release's metadata for this platform, read through the net client. */
  info(tag: string): Promise<Result<ReleaseInfo>>;
  /** Downloads the release's installer, or finds it already downloaded, and checks its SHA-512. */
  download(
    tag: string,
    info: ReleaseInfo,
    progress: (share: number) => void,
  ): Promise<Result<void>>;
  /** Installs the downloaded update; true when it started, so Nusic can quit. Only on user action. */
  install(): Promise<boolean>;
}

export interface InstallerDeps {
  http: NetClient;
  kind: 'appimage' | 'nsis';
  version: string;
  isOffline: () => boolean;
  /** Where the download waits for its install: userData (security.md §9). */
  userData: string;
  /** electron-builder's app-update.yml, in the app's resources. */
  configPath: string;
  /** Registers a handler for the app's quit. */
  onQuit: (handler: (exitCode: number) => void) => void;
  /** Read at quit: whether a downloaded update installs then (`updates.installOnQuit`). */
  installOnQuit: () => boolean;
  /** Starts the replaced AppImage once this process has exited. */
  relaunch: (execPath: string) => void;
  /** Bytes a download must leave free on the disk (`downloads.diskFloorMb`, security.md §8). */
  diskFloor: () => number;
  arch?: string;
}

const sha512 = async (file: string): Promise<string> => {
  const hash = createHash('sha512');
  for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  return hash.digest('base64');
};

const fail = (code: string, key: string): Result<never> => err(code, `error.updates.${key}`);

/**
 * electron-updater's AppImage install runs `mv` by name: on Linux, only the system's is found
 * (ADR-523, security.md §3).
 */
function systemPath<T>(run: () => T): T {
  if (process.platform === 'win32') return run();
  const saved = process.env.PATH;
  process.env.PATH = '/usr/bin:/bin';
  try {
    return run();
  } finally {
    if (saved === undefined) delete process.env.PATH;
    else process.env.PATH = saved;
  }
}

export function createInstaller(deps: InstallerDeps): Installer {
  const arch = deps.arch ?? process.arch;
  // electron-builder's names for the update metadata (its updateInfoBuilder; GitHub releases have
  // one channel, `latest`).
  const channelFile =
    deps.kind === 'nsis' ? 'latest.yml' : `latest-linux${arch === 'x64' ? '' : `-${arch}`}.yml`;
  const asset = (tag: string, name: string): string =>
    `${REPO_URL}/releases/download/${encodeURIComponent(tag)}/${encodeURIComponent(name)}`;
  /** What electron-updater is to install: the tag and its metadata. */
  let current: { tag: string; info: ReleaseInfo } | null = null;
  let progress: (share: number) => void = () => undefined;
  let updater: AppImageUpdater | NsisUpdater | null = null;
  /**
   * Whether electron-updater's file is downloaded and checked. A later download first empties its
   * folder, so an earlier update must never install while one is under way or after it failed.
   */
  let downloaded = false;
  /** Whether the installer started, once electron-updater's NSIS install spawned it (ADR-542). */
  let spawned: Promise<boolean> | null = null;

  /** electron-updater's only way out: the net client, then the SHA-512 from the metadata. */
  const executor = {
    async download(url: URL, destination: string, o: { sha512?: string | null }): Promise<string> {
      const file = current?.info.files.find((f) => url.pathname.endsWith(`/${f.url}`));
      if (!file || !o.sha512)
        throw Object.assign(new Error('unknown file'), { code: 'NUSIC_FILE' });
      const r = await deps.http.request({
        url: url.href,
        purpose: 'update-download',
        toFile: destination,
        maxBytes: file.size,
        onProgress: (bytes) => {
          progress(bytes / file.size);
        },
      });
      if (!r.ok) throw Object.assign(new Error(r.error.code), { code: r.error.code });
      if ((await sha512(destination)) !== o.sha512) {
        await rm(destination, { force: true });
        throw Object.assign(new Error('checksum mismatch'), { code: 'ERR_CHECKSUM_MISMATCH' });
      }
      return destination;
    },
  };

  async function load(): Promise<AppImageUpdater | NsisUpdater> {
    if (updater) return updater;
    const { AppImageUpdater, NsisUpdater, Provider } = await import('electron-updater');
    /** The release found by the check, never fetched by electron-updater itself. */
    class Feed extends Provider<UpdateInfo> {
      constructor(_options: unknown, _updater: unknown, runtime: ProviderRuntimeOptions) {
        super(runtime);
      }
      getLatestVersion(): Promise<UpdateInfo> {
        if (!current) return Promise.reject(new Error('no release'));
        const { info } = current;
        const [first] = info.files;
        // `path`, `sha512` and `releaseDate` are deprecated or unused; the type still asks for them.
        return Promise.resolve({
          ...info,
          path: first?.url ?? '',
          sha512: first?.sha512 ?? '',
          releaseDate: '',
        });
      }
      resolveFiles(info: UpdateInfo) {
        const tag = current?.tag ?? '';
        return info.files.map((f) => ({ url: new URL(asset(tag, f.url)), info: f }));
      }
    }
    // Not electron-updater's own app adapter: downloads wait in userData, not the OS cache, and
    // install-on-quit asks the setting at quit time, not at download time.
    const adapter = {
      version: deps.version,
      name: APP_NAME,
      isPackaged: true,
      appUpdateConfigPath: deps.configPath,
      userDataPath: deps.userData,
      baseCachePath: deps.userData,
      whenReady: () => Promise.resolve(),
      // Used only by quitAndInstall, which Nusic never calls: install() quits through the app.
      relaunch: () => undefined,
      quit: () => undefined,
      onQuit: (handler: (exitCode: number) => void) => {
        deps.onQuit((code) => {
          if (!downloaded || !deps.installOnQuit()) return;
          systemPath(() => {
            handler(code);
          });
        });
      },
    };
    const u =
      deps.kind === 'nsis' ? new NsisUpdater(null, adapter) : new AppImageUpdater(null, adapter);
    // electron-updater 6.8.11 makes every request through this internal field (ADR-521).
    Object.assign(u, { httpExecutor: executor });
    // ...and starts every process but the AppImage's `mv` and new file through this one. Its NSIS
    // install falls back to elevate.exe on EACCES or UNKNOWN and to shell.openPath on ENOENT
    // (ADR-542): only the downloaded installer runs, and a failure to start it carries a code
    // that matches neither fallback, so electron-updater only reports it.
    const internal = u as unknown as {
      installerPath: string | null;
      spawnLog: (cmd: string, ...rest: unknown[]) => Promise<boolean>;
    };
    const spawnLog = internal.spawnLog.bind(u);
    Object.assign(u, {
      spawnLog: (cmd: string, ...rest: unknown[]): Promise<boolean> => {
        const run =
          cmd === internal.installerPath
            ? spawnLog(cmd, ...rest)
            : Promise.reject(new Error('not the downloaded installer'));
        const out = run.catch((e: unknown) => {
          throw Object.assign(new Error('the update installer did not start', { cause: e }), {
            code: 'NUSIC_INSTALL_FAILED',
          });
        });
        spawned = out.then(
          () => true,
          () => false,
        );
        return out;
      },
    });
    u.logger = log;
    u.autoDownload = false;
    u.autoInstallOnAppQuit = true; // the adapter's onQuit decides
    u.allowDowngrade = false;
    u.disableDifferentialDownload = true;
    u.disableWebInstaller = true;
    u.setFeedURL({ provider: 'custom', updateProvider: Feed });
    updater = u;
    return u;
  }

  return {
    async info(tag) {
      const url = asset(tag, channelFile);
      const r = await deps.http.request({ url, purpose: 'update-check', maxBytes: 64 * 1024 });
      if (!r.ok) return TRANSIENT.has(r.error.code) ? r : fail('UPDATES_NO_INFO', 'noInfo');
      let data: unknown;
      try {
        // electron-updater's own reader of the metadata (js-yaml's safe default schema).
        const { parseUpdateInfo } = await import('electron-updater/out/providers/Provider.js');
        data = parseUpdateInfo(new TextDecoder().decode(r.value.body), channelFile, new URL(url));
      } catch {
        return fail('UPDATES_NO_INFO', 'noInfo');
      }
      const parsed = ReleaseInfoSchema.safeParse(data);
      return parsed.success ? ok(parsed.data) : fail('UPDATES_NO_INFO', 'noInfo');
    },

    async download(tag, info, onProgress) {
      downloaded = false;
      if (deps.isOffline()) return err('NET_OFFLINE', 'error.net.offline');
      current = { tag, info };
      progress = onProgress;
      try {
        const disk = await statfs(deps.userData);
        const need = info.files.reduce((n, f) => n + f.size, 0);
        if (disk.bavail * disk.bsize - deps.diskFloor() < need) return fail('UPDATES_DISK', 'disk');
        const u = await load();
        const found = await u.checkForUpdates();
        // electron-updater compares versions too, and never offers an older one.
        if (!found?.isUpdateAvailable) return fail('UPDATES_NONE', 'none');
        await u.downloadUpdate();
        downloaded = true;
        return ok(undefined);
      } catch (e) {
        const code = (e as { code?: unknown }).code;
        log.warn('update download failed', code);
        if (code === 'ERR_CHECKSUM_MISMATCH') return fail('UPDATES_CHECKSUM', 'checksum');
        if (code === 'NET_OFFLINE') return err('NET_OFFLINE', 'error.net.offline');
        return fail('UPDATES_DOWNLOAD', 'downloadFailed');
      } finally {
        progress = () => undefined;
      }
    },

    async install() {
      if (!updater || !downloaded) return false;
      // An AppImage whose name carries its version gets the new version's name.
      let target = process.env.APPIMAGE;
      updater.once('appimage-filename-updated', (path: string) => {
        target = path;
      });
      // Silent. Windows: the installer starts Nusic once it is done. AppImage: the file is
      // replaced now, and the new one starts after this process exits, so the single-instance
      // lock is free by then.
      const u = updater;
      spawned = null;
      if (!systemPath(() => u.install(true, deps.kind === 'nsis'))) return false;
      // The NSIS installer starts asynchronously: Nusic quits only once it has.
      if ((await (spawned as Promise<boolean> | null)) === false) return false;
      if (deps.kind === 'appimage' && target) deps.relaunch(target);
      return true;
    },
  };
}
