// App updates (phase-5 §5.7, ADR-375, ADR-376). Asks GitHub Releases, through the net client, at
// most once a day, whether a newer Nusic exists, and says so with a link to the release page.
// pacman and deb installs never ask: their updates come from the package manager. Installing is
// a seam (`install`) nothing fills until electron-updater is approved, so Nusic only notifies.
import { z } from 'zod';
import { APP_OWNER, APP_SLUG, REPO_URL } from '../shared/constants';
import type { EventPayload, INSTALL_KINDS, RequestOutput } from '../shared/ipc/contract';
import { err, ok, type Result } from '../shared/result';
import { compareVersions } from './db/database';
import type { NetClient } from './net/client';
import type { JsonFile } from './player/session';
import { DAY_MS } from './tools/manager';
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

const TAG = /^v?(\d{1,6}\.\d{1,6}\.\d{1,6})$/;
const ReleaseSchema = z.object({ tag_name: z.string().max(50), draft: z.boolean().optional() });
export const RELEASES_API = `https://api.github.com/repos/${APP_OWNER}/${APP_SLUG}/releases/latest`;

export const UpdatesFileSchema = z.object({
  lastCheck: z.number().int().nullable(),
  /** The newer release the last check found: its tag. */
  latest: z.string().regex(TAG).nullable(),
  /** The release the user was told about, so each is announced once. */
  told: z.string().max(50).nullable(),
  /** The last time GitHub was asked, answered or not: a failing check waits a day too. */
  lastTry: z.number().int().nullable().default(null),
});
export type UpdatesFile = z.output<typeof UpdatesFileSchema>;

export interface UpdatesDeps {
  http: NetClient;
  kind: InstallKind;
  version: string;
  enabled: () => boolean;
  isOffline: () => boolean;
  file: JsonFile<UpdatesFile>;
  notify: (n: EventPayload<'app.notice'>) => void;
  now?: () => number;
  /**
   * Installs a release (ADR-376): unset until electron-updater is approved. Whatever fills it must
   * verify the update's signature over HTTPS (security.md threat 20), run only for AppImage and
   * NSIS installs, and only when the user opted in.
   */
  install?: (tag: string) => Promise<Result<void>>;
}

export function createUpdates(deps: UpdatesDeps) {
  const now = deps.now ?? Date.now;
  let state: UpdatesFile = { lastCheck: null, latest: null, told: null, lastTry: null };
  let loaded: Promise<void> | null = null;
  const load = (): Promise<void> =>
    (loaded ??= deps.file.read().then((saved) => {
      if (saved) state = saved;
    }));
  const version = (tag: string): string => TAG.exec(tag)?.[1] ?? '0.0.0';
  /** The saved newer tag, while it is still newer than this copy. */
  const newer = (): string | null =>
    state.latest !== null && compareVersions(version(state.latest), deps.version) > 0
      ? state.latest
      : null;

  return {
    /**
     * Asks GitHub, at most once a day unless `force` (the user's Check now). Never for package
     * installs or development builds, never offline.
     */
    async check(force: boolean): Promise<Result<void>> {
      await load();
      if (!checks(deps.kind))
        return force ? err('UPDATES_OFF', 'error.updates.off') : ok(undefined);
      if (deps.isOffline()) return force ? err('NET_OFFLINE', 'error.net.offline') : ok(undefined);
      if (!force && !deps.enabled()) return ok(undefined);
      if (!force && state.lastTry !== null && now() - state.lastTry < DAY_MS) return ok(undefined);
      state = { ...state, lastTry: now() };
      deps.file.write(state);
      const r = await deps.http.json(
        {
          url: RELEASES_API,
          purpose: 'update-check',
          headers: { accept: 'application/vnd.github+json' },
          maxBytes: 1024 * 1024,
        },
        ReleaseSchema,
      );
      // No release published yet answers 404: nothing newer.
      if (!r.ok && r.error.status !== 404) {
        log.warn('update check failed', r.error.code);
        return force ? err('UPDATES_FAILED', 'error.updates.failed') : ok(undefined);
      }
      const tag = r.ok && !r.value.draft && TAG.test(r.value.tag_name) ? r.value.tag_name : null;
      const latest = tag !== null && compareVersions(version(tag), deps.version) > 0 ? tag : null;
      state = { ...state, lastCheck: now(), latest };
      if (latest !== null && state.told !== latest) {
        state.told = latest;
        deps.notify({
          level: 'info',
          messageKey: 'notice.updates.available',
          params: { version: version(latest) },
          action: { labelKey: 'notice.updates.open', command: 'app.openReleasePage' },
        });
      }
      deps.file.write(state);
      return ok(undefined);
    },
    async view(): Promise<RequestOutput<'updates.get'>> {
      await load();
      const tag = newer();
      return { kind: deps.kind, lastCheck: state.lastCheck, latest: tag && version(tag) };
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
