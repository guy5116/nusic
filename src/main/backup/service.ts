// Backup commands (phase-5 §5.7, ADR-370–373). Files come from main's native dialogs only;
// Electron specifics are injected by src/main/index.ts.
import { rm } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type Database from 'better-sqlite3';
import { BACKUP_FORMAT, FILE_SCOPES } from '../../shared/backup';
import { APP_SLUG, BACKUP_EXT } from '../../shared/constants';
import { i18n, t } from '../../shared/i18n';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import { importedProfileSettings, type SettingId } from '../../shared/settings';
import { onMainCommand } from '../commands/dispatcher';
import type { SettingsStore } from '../settings/store';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import {
  checkedValues,
  markReady,
  readSettingsFile,
  RESTORE_DIR,
  settingsFile,
  stageRestore,
  writeArchive,
} from './archive';

const log = logger('backup');

export type BackupFile = 'settings' | 'archive';

export interface BackupDeps {
  sqlite: Database.Database;
  settings: Pick<SettingsStore, 'stored' | 'set'>;
  userData: string;
  appVersion: string;
  schemaVersion: number;
  /** The user's theme IDs, and the store's pack export. */
  themes: () => string[];
  exportTheme: (id: string, dest: string) => Promise<Result<unknown>>;
  /** Every profile and its settings (6.6), the one in use as it is now. */
  profiles: () => Promise<{ name: string; values: Record<string, unknown> }[]>;
  /** A portable library is open: its database isn't the profile's to restore (ADR-373). */
  portable: boolean;
  saveFile: (defaultName: string, kind: BackupFile) => Promise<string | null>;
  openFile: (kind: BackupFile) => Promise<string | null>;
  /** A native yes/no question (security.md §7); true for yes. */
  confirm: (q: { message: string; detail: string; yes: string }) => Promise<boolean>;
  notify: (n: EventPayload<'app.notice'>) => void;
  /** Restarts Nusic, which applies the restore before it opens anything. */
  restart: () => void;
  now?: () => number;
}

const EXT: Record<BackupFile, string> = { settings: '.json', archive: BACKUP_EXT };

export function createBackups(deps: BackupDeps): void {
  const now = deps.now ?? Date.now;
  // Exports and restores share their scratch folders: one at a time (a double click waits).
  let queue: Promise<unknown> = Promise.resolve();
  const serial = <T>(run: () => Promise<T>): Promise<T> => {
    const next = queue.then(run, run);
    queue = next.catch(() => undefined);
    return next;
  };
  const day = (): string => new Date(now()).toISOString().slice(0, 10);
  const info = (messageKey: string, params: Record<string, string | number> = {}): void => {
    deps.notify({ level: 'info', messageKey, params });
  };
  /** A failure said in a notice too (renderer-run commands drop their result). */
  const fail = (r: Result<never>): Result<never> => {
    if (!r.ok) deps.notify({ level: 'error', messageKey: r.error.messageKey });
    return r;
  };
  /** The save dialog's file, if it has the right extension: a typo must never replace a song. */
  const saveAs = async (name: string, kind: BackupFile): Promise<Result<string | null>> => {
    const file = await deps.saveFile(name, kind);
    if (file === null || file.toLowerCase().endsWith(EXT[kind])) return ok(file);
    return fail(err('BACKUP_WRONG_NAME', `error.backup.wrongName.${kind}`));
  };

  onMainCommand('backup.exportSettings', async () => {
    const chosen = await saveAs(`${APP_SLUG}-settings-${day()}.json`, 'settings');
    if (!chosen.ok || chosen.value === null) return chosen;
    const file = chosen.value;
    const data = settingsFile((id: SettingId) => deps.settings.stored(id), now(), deps.appVersion);
    try {
      await writeFileAtomic(file, `${JSON.stringify(data, null, 2)}\n`);
    } catch (e) {
      log.warn('settings export failed', e);
      return fail(err('BACKUP_FAILED', 'error.backup.failed'));
    }
    info('notice.backup.settingsExported', { file: basename(file) });
    return ok({});
  });

  // Profile and library settings only: app settings (integrations, tools, network) change only
  // through a full restore, which asks first (§5.7, phase-6 §6.6). A settings file may be someone
  // else's, so its profile values go through a profile import's narrower check (ADR-430, ADR-540).
  onMainCommand('backup.importSettings', async () => {
    const path = await deps.openFile('settings');
    if (path === null) return ok({});
    const file = await readSettingsFile(path);
    if (!file.ok) return fail(file);
    let count = 0;
    let left = 0;
    for (const scope of FILE_SCOPES) {
      const checked = checkedValues(file.value.values[scope], scope);
      const values = scope === 'profile' ? importedProfileSettings(checked) : checked;
      if (scope === 'app') {
        left = Object.keys(values).length;
        continue;
      }
      for (const [id, value] of Object.entries(values))
        if ((await deps.settings.set(id, value)).ok) count++;
    }
    info(left > 0 ? 'notice.backup.settingsImportedApp' : 'notice.backup.settingsImported', {
      count,
      left,
    });
    return ok({});
  });

  onMainCommand('backup.exportArchive', () => serial(exportArchive));
  onMainCommand('backup.restoreArchive', () => serial(restoreArchive));

  async function exportArchive(): Promise<Result<unknown>> {
    const chosen = await saveAs(`${APP_SLUG}-backup-${day()}${BACKUP_EXT}`, 'archive');
    if (!chosen.ok || chosen.value === null) return chosen;
    const file = chosen.value;
    const r = await writeArchive(file, {
      sqlite: deps.sqlite,
      work: join(deps.userData, 'backup-work'),
      meta: {
        format: BACKUP_FORMAT,
        version: 1,
        createdAt: now(),
        appVersion: deps.appVersion,
        schemaVersion: deps.schemaVersion,
      },
      settings: settingsFile((id) => deps.settings.stored(id), now(), deps.appVersion),
      themes: deps.themes(),
      exportTheme: deps.exportTheme,
      profiles: await deps.profiles(),
    });
    if (!r.ok) return fail(r);
    info('notice.backup.archived', { file: basename(file) });
    return ok({});
  }

  async function restoreArchive(): Promise<Result<unknown>> {
    if (deps.portable) return fail(err('BACKUP_PORTABLE', 'error.backup.portable'));
    const path = await deps.openFile('archive');
    if (path === null) return ok({});
    const dir = join(deps.userData, RESTORE_DIR);
    const staged = await stageRestore(path, dir, {
      schemaVersion: deps.schemaVersion,
      version: deps.appVersion,
      floorBytes: deps.settings.stored('downloads.diskFloorMb') * 1024 * 1024,
    });
    if (!staged.ok) {
      await rm(dir, { recursive: true, force: true });
      return fail(staged);
    }
    const s = staged.value;
    const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'long' }).format(
      s.meta.createdAt,
    );
    const yes = await deps.confirm({
      message: t('backup.restoreConfirm', { date }),
      detail: t('backup.restoreDetail', {
        version: s.meta.appVersion,
        tracks: s.tracks,
        playlists: s.playlists,
        themes: s.themes,
      }),
      yes: t('backup.restoreYes'),
    });
    if (!yes) {
      await rm(dir, { recursive: true, force: true });
      return ok({});
    }
    await markReady(dir);
    deps.restart();
    return ok({});
  }
}
