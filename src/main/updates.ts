// App updates (phase-5 §5.7, ADR-375, ADR-521–524). Asks GitHub Releases, through the net client,
// at most once a day, whether a newer Nusic exists. An AppImage or NSIS install with checks on
// downloads it in the background (update-installer.ts) and offers Restart to update; everything
// else is told, with a link to the release page. pacman and deb installs never ask: their updates
// come from the package manager. Nothing installs without the user's action.
import { z } from 'zod';
import { APP_OWNER, APP_SLUG, REPO_URL } from '../shared/constants';
import type { EventPayload, INSTALL_KINDS, RequestOutput } from '../shared/ipc/contract';
import { err, ok, type Result } from '../shared/result';
import { compareVersions } from './db/database';
import type { NetClient } from './net/client';
import type { JsonFile } from './player/session';
import { DAY_MS } from './tools/manager';
import { ReleaseInfoSchema, TRANSIENT, type Installer } from './update-installer';
import { logger } from './util/logger';

const log = logger('updates');

/**
 * How this copy was installed. AppImage and NSIS are what electron-updater can update; the
 * portable .exe and macOS can only be told. Linux builds that aren't AppImages are the pacman
 * and deb packages. Development and test builds never ask.
 */
export type InstallKind = (typeof INSTALL_KINDS)[number];

export function installKind(o: {
  packaged: boolean;
  flavor: string;
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  execPath: string;
}): InstallKind {
  if (!o.packaged || o.flavor !== 'release') return 'dev';
  // electron-builder's AppImage runtime and portable launcher set these. Children inherit them,
  // so an AppImage also runs from its own mount (APPDIR): a package started by one stays a package.
  if (o.platform === 'linux')
    return o.env.APPIMAGE && o.env.APPDIR && o.execPath.startsWith(`${o.env.APPDIR}/`)
      ? 'appimage'
      : 'package';
  if (o.platform === 'win32') return o.env.PORTABLE_EXECUTABLE_DIR ? 'portable' : 'nsis';
  return 'mac';
}

export const checks = (kind: InstallKind): boolean => kind !== 'package' && kind !== 'dev';
/** The kinds Nusic installs itself (ADR-521): the rest are only told. */
export const installs = (kind: InstallKind): kind is 'appimage' | 'nsis' =>
  kind === 'appimage' || kind === 'nsis';

/** `vX.Y.Z`, or with a pre-release part (`v1.3.0-beta.1`) that only an opt-in accepts (ADR-524). */
const TAG = /^v?(\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z]{1,20}(?:\.[0-9A-Za-z]{1,20}){0,4})?)$/;
const ReleaseSchema = z.object({ tag_name: z.string().max(50), draft: z.boolean().optional() });
const RELEASES = `https://api.github.com/repos/${APP_OWNER}/${APP_SLUG}/releases`;
export const RELEASES_API = `${RELEASES}/latest`;

/** Semver precedence (semver.org §11) for `X.Y.Z` with an optional pre-release part. */
export function compareSemver(a: string, b: string): number {
  const [x = '', xp] = a.split(/-(.*)/s);
  const [y = '', yp] = b.split(/-(.*)/s);
  const core = compareVersions(x, y);
  if (core !== 0 || xp === yp) return core;
  if (xp === undefined) return 1; // a release ranks above its pre-releases
  if (yp === undefined) return -1;
  const xs = xp.split('.');
  const ys = yp.split('.');
  for (let i = 0; ; i++) {
    const p = xs[i];
    const q = ys[i];
    if (p === undefined || q === undefined) return p === q ? 0 : p === undefined ? -1 : 1;
    if (p === q) continue;
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) return Math.sign(Number(p) - Number(q));
    if (pn !== qn) return pn ? -1 : 1;
    return p < q ? -1 : 1;
  }
}

export const UpdatesFileSchema = z.object({
  lastCheck: z.number().int().nullable(),
  /** The newer release the last check found: its tag. */
  latest: z.string().regex(TAG).nullable(),
  /** The release the user was told about, so each is announced once. */
  told: z.string().max(50).nullable(),
  /** The last time GitHub was asked, answered or not: a failing check waits a day too. */
  lastTry: z.number().int().nullable().default(null),
  /** The newer release's metadata once read, so its download is found again after a restart. */
  pending: z
    .object({ tag: z.string().regex(TAG), info: ReleaseInfoSchema })
    .nullable()
    .default(null),
  /** A release whose download failed: only Check now tries it again. */
  failed: z.string().max(50).nullable().default(null),
});
export type UpdatesFile = z.output<typeof UpdatesFileSchema>;

export interface UpdatesDeps {
  http: NetClient;
  kind: InstallKind;
  version: string;
  enabled: () => boolean;
  /** `updates.prerelease`: pre-releases are offered only when the user opted in. */
  prerelease: () => boolean;
  isOffline: () => boolean;
  file: JsonFile<UpdatesFile>;
  notify: (n: EventPayload<'app.notice'>) => void;
  now?: () => number;
  /** Downloads and installs, for AppImage and NSIS installs only. */
  installer?: Installer;
}

export function createUpdates(deps: UpdatesDeps) {
  const now = deps.now ?? Date.now;
  let state: UpdatesFile = {
    lastCheck: null,
    latest: null,
    told: null,
    lastTry: null,
    pending: null,
    failed: null,
  };
  let loaded: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loaded ??= deps.file.read().then((saved) => {
      if (saved) state = saved;
    }));
  const version = (tag: string): string => TAG.exec(tag)?.[1] ?? '0.0.0';
  const newerThanThis = (tag: string): boolean => compareSemver(version(tag), deps.version) > 0;
  const acceptable = (tag: string): boolean =>
    TAG.test(tag) && (deps.prerelease() || !version(tag).includes('-'));
  /** The saved newer tag, while it is still newer than this copy and still wanted. */
  const newer = (): string | null =>
    state.latest !== null && acceptable(state.latest) && newerThanThis(state.latest)
      ? state.latest
      : null;
  /** The download under way and its share done; the tag downloaded and checked. */
  let progress: number | null = null;
  let preparing: Promise<void> | null = null;
  let ready: string | null = null;
  /** The downloaded update is the newer release, still wanted (a pre-release opt-out included). */
  const isReady = (): boolean => ready !== null && ready === newer();
  const save = (next: Partial<UpdatesFile>): void => {
    state = { ...state, ...next };
    deps.file.write(state);
  };
  const tell = (tag: string): void => {
    save({ told: tag });
    deps.notify({
      level: 'info',
      messageKey: 'notice.updates.available',
      params: { version: version(tag) },
      action: { labelKey: 'notice.updates.open', command: 'app.openReleasePage' },
    });
  };

  /** The newest acceptable release on GitHub: null for none, undefined when GitHub failed. */
  async function newest(): Promise<string | null | undefined> {
    const req = { purpose: 'update-check', maxBytes: 1024 * 1024 } as const;
    const headers = { accept: 'application/vnd.github+json' };
    if (!deps.prerelease()) {
      const r = await deps.http.json({ ...req, url: RELEASES_API, headers }, ReleaseSchema);
      // No release published yet answers 404: nothing newer.
      if (!r.ok) return r.error.status === 404 ? null : undefined;
      return !r.value.draft && acceptable(r.value.tag_name) ? r.value.tag_name : null;
    }
    // GitHub's latest leaves pre-releases out, so the opt-in reads the newest few instead.
    const r = await deps.http.json(
      { ...req, url: `${RELEASES}?per_page=20`, headers },
      z.array(ReleaseSchema).max(100),
    );
    if (!r.ok) return undefined;
    const tags = r.value.filter((x) => !x.draft && acceptable(x.tag_name)).map((x) => x.tag_name);
    return tags.reduce<string | null>(
      (best, t) => (best === null || compareSemver(version(t), version(best)) > 0 ? t : best),
      null,
    );
  }

  /**
   * Downloads the newer release in the background, for AppImage and NSIS installs with checks on,
   * then offers Restart to update. A download that failed waits for Check now (`force`).
   */
  function prepare(force: boolean): Promise<void> {
    const tag = newer();
    const { installer } = deps;
    if (preparing) return preparing;
    if (!installer || tag === null || ready === tag || !deps.enabled() || deps.isOffline())
      return Promise.resolve();
    if (!force && state.failed === tag) return Promise.resolve();
    progress = 0;
    const run = async (): Promise<void> => {
      let info = state.pending?.tag === tag ? state.pending.info : null;
      if (!info) {
        const r = await installer.info(tag);
        // The metadata must name the release it came with.
        if (!r.ok || r.value.version !== version(tag)) {
          fallback(tag, r, force);
          return;
        }
        info = r.value;
        save({ pending: { tag, info } });
      }
      const d = await installer.download(tag, info, (share) => {
        progress = Math.min(1, share);
      });
      if (!d.ok) {
        fallback(tag, d, force);
        return;
      }
      ready = tag;
      save({ told: tag, failed: null });
      deps.notify({
        level: 'info',
        messageKey: 'notice.updates.ready',
        params: { version: version(tag) },
        action: { labelKey: 'notice.updates.restart', command: 'app.installUpdate' },
      });
    };
    preparing = run().finally(() => {
      progress = null;
      preparing = null;
    });
    return preparing;
  }

  /**
   * The download didn't happen. A passing net failure, or electron-updater declining (no
   * `APPIMAGE`, say), waits for the next try; anything else says so, once per release unless the
   * user asked (Check now).
   */
  function fallback(tag: string, r: Result<unknown>, force: boolean): void {
    log.warn('update not downloaded', r.ok ? 'version mismatch' : r.error.code);
    if (!r.ok && (TRANSIENT.has(r.error.code) || r.error.code === 'UPDATES_NONE')) return;
    const messageKey = r.ok ? 'error.updates.noInfo' : r.error.messageKey;
    if (state.failed === tag && !force) return;
    save({ failed: tag, told: tag });
    deps.notify({
      level: 'warning',
      messageKey,
      params: { version: version(tag) },
      action: { labelKey: 'notice.updates.open', command: 'app.openReleasePage' },
    });
  }

  return {
    /**
     * Asks GitHub, at most once a day unless `force` (the user's Check now), then prepares the
     * update. Never for package installs or development builds, never offline.
     */
    async check(force: boolean): Promise<Result<void>> {
      await load();
      if (!checks(deps.kind))
        return force ? err('UPDATES_OFF', 'error.updates.off') : ok(undefined);
      if (deps.isOffline()) return force ? err('NET_OFFLINE', 'error.net.offline') : ok(undefined);
      if (!force && !deps.enabled()) return ok(undefined);
      if (force || state.lastTry === null || now() - state.lastTry >= DAY_MS) {
        save({ lastTry: now() });
        const tag = await newest();
        if (tag === undefined) {
          log.warn('update check failed');
          return force ? err('UPDATES_FAILED', 'error.updates.failed') : ok(undefined);
        }
        const latest = tag !== null && newerThanThis(tag) ? tag : null;
        save({ lastCheck: now(), latest });
        // Installs that download say so once the update is ready instead.
        const downloads = deps.installer !== undefined && deps.enabled();
        if (latest !== null && state.told !== latest && !downloads) tell(latest);
      }
      void prepare(force);
      return ok(undefined);
    },
    /** Read at quit, with `updates.installOnQuit`: a quit installs only what Restart would. */
    isReady,
    /** Resolves once a download started by the last check has ended. */
    settled: (): Promise<void> => preparing ?? Promise.resolve(),
    /** Installs the downloaded update: only ever on the user's action (ADR-523). */
    async install(): Promise<Result<void>> {
      if (!deps.installer || !isReady()) return err('UPDATES_NOT_READY', 'error.updates.notReady');
      return (await deps.installer.install())
        ? ok(undefined)
        : err('UPDATES_INSTALL_FAILED', 'error.updates.installFailed');
    },
    /** When a check last started, whether or not it got an answer (the Privacy page). */
    async lastTry(): Promise<number | null> {
      await load();
      return state.lastTry;
    },
    async view(): Promise<RequestOutput<'updates.get'>> {
      await load();
      const tag = newer();
      return {
        kind: deps.kind,
        lastCheck: state.lastCheck,
        latest: tag && version(tag),
        progress: tag === null ? null : progress,
        ready: isReady(),
      };
    },
    /** The newer release's page, built here from the checked tag; null when there is none. */
    async releasePage(): Promise<string | null> {
      await load();
      const tag = newer();
      return tag && `${REPO_URL}/releases/tag/${encodeURIComponent(tag)}`;
    },
  };
}
export type Updates = ReturnType<typeof createUpdates>;
