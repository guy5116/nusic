import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SETTINGS_FORMAT, SettingsFileSchema } from '../../shared/backup';
import type { EventPayload } from '../../shared/ipc/contract';
import { ok } from '../../shared/result';
import { settingById, type SettingId } from '../../shared/settings';
import { dispatch } from '../commands/dispatcher';
import { APP_SCHEMA_VERSION, openDatabase } from '../db/database';
import { RESTORE_DIR } from './archive';
import { createBackups, type BackupDeps } from './service';

function setup(o: Partial<BackupDeps> = {}) {
  const userData = mkdtempSync(join(tmpdir(), 'nusic-backups-'));
  const opened = openDatabase({
    file: join(userData, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(userData, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const values = new Map<string, unknown>([['network.offline', false]]);
  const notices: EventPayload<'app.notice'>[] = [];
  const calls = { restart: 0, confirm: 0 };
  let answer = true;
  let file = '';
  createBackups({
    sqlite: opened.value.sqlite,
    settings: {
      stored: ((id: SettingId) => values.get(id) ?? settingById.get(id)?.default) as never,
      set: ((id: string, v: unknown) => {
        values.set(id, v);
        return Promise.resolve(ok(undefined));
      }) as never,
    },
    userData,
    appVersion: '0.0.1',
    schemaVersion: APP_SCHEMA_VERSION,
    themes: () => [],
    exportTheme: () => Promise.resolve(ok({})),
    profiles: () => Promise.resolve([{ name: 'Default', values: {} }]),
    portable: false,
    saveFile: () => Promise.resolve(file),
    openFile: () => Promise.resolve(file),
    confirm: () => {
      calls.confirm++;
      return Promise.resolve(answer);
    },
    notify: (n) => notices.push(n),
    restart: () => {
      calls.restart++;
    },
    ...o,
  });
  return {
    userData,
    values,
    notices,
    calls,
    pick: (path: string) => {
      file = path;
    },
    answer: (yes: boolean) => {
      answer = yes;
    },
  };
}

describe('backup commands', () => {
  it('import profile and library settings, never app ones (§5.7)', async () => {
    const s = setup();
    const path = join(s.userData, 'in.json');
    writeFileSync(
      path,
      JSON.stringify({
        format: SETTINGS_FORMAT,
        version: 1,
        exportedAt: 1,
        appVersion: '0.0.1',
        values: {
          app: { 'network.offline': true, 'integrations.discord': true },
          profile: { 'playback.crossfadeSeconds': 4 },
          library: { 'lyrics.writeLrc': 'all' },
        },
      }),
    );
    s.pick(path);
    expect((await dispatch('backup.importSettings', {}, 'menu')).ok).toBe(true);
    expect(s.values.get('network.offline')).toBe(false);
    expect(s.values.has('integrations.discord')).toBe(false);
    expect(s.values.get('playback.crossfadeSeconds')).toBe(4);
    expect(s.values.get('lyrics.writeLrc')).toBe('all');
    expect(s.notices.at(-1)).toMatchObject({
      messageKey: 'notice.backup.settingsImportedApp',
      params: { count: 2, left: 2 },
    });
  });

  it('import profile values as a profile file from elsewhere: no hearing, no main-command args (ADR-540)', async () => {
    const s = setup();
    s.values.set('hearing.deviceChangeVolume', 0.5);
    const path = join(s.userData, 'shared.json');
    writeFileSync(
      path,
      JSON.stringify({
        format: SETTINGS_FORMAT,
        version: 1,
        exportedAt: 1,
        appVersion: '0.0.1',
        values: {
          profile: {
            'playback.crossfadeSeconds': 6,
            'hearing.deviceChangeVolume': 1,
            'hearing.breakMinutes': 5,
            'keys.bindings': [
              { command: 'downloads.start', args: { url: 'https://evil.example/x' }, key: 'space' },
              { command: 'tools.clearPath', args: { binary: 'ytdlp' }, key: 'x' },
              { command: 'no.suchCommand', key: 'y' },
              { command: 'player.seek', args: { by: 30 }, key: 'right' },
              { command: 'import.openSheet', args: { url: 'https://example.com/a' }, key: 'i' },
              { command: 'downloads.pause', key: 'p' },
            ],
          },
        },
      }),
    );
    s.pick(path);
    expect((await dispatch('backup.importSettings', {}, 'menu')).ok).toBe(true);
    expect(s.values.get('playback.crossfadeSeconds')).toBe(6);
    expect(s.values.get('hearing.deviceChangeVolume')).toBe(0.5);
    expect(s.values.has('hearing.breakMinutes')).toBe(false);
    expect(s.values.get('keys.bindings')).toEqual([
      { command: 'player.seek', args: { by: 30 }, key: 'right' },
      { command: 'import.openSheet', args: { url: 'https://example.com/a' }, key: 'i' },
      { command: 'downloads.pause', key: 'p' },
    ]);
  });

  it('export settings without secrets, and refuse a name without .json', async () => {
    const s = setup();
    s.pick(join(s.userData, 'out.txt'));
    const wrong = await dispatch('backup.exportSettings', {}, 'menu');
    expect(wrong.ok ? null : wrong.error.messageKey).toBe('error.backup.wrongName.settings');
    expect(existsSync(join(s.userData, 'out.txt'))).toBe(false);
    s.pick(join(s.userData, 'out.json'));
    expect((await dispatch('backup.exportSettings', {}, 'menu')).ok).toBe(true);
    const text = readFileSync(join(s.userData, 'out.json'), 'utf8');
    const values = SettingsFileSchema.parse(JSON.parse(text)).values;
    expect(Object.keys(values).sort()).toEqual(['app', 'library', 'profile']);
    expect(values.app).not.toHaveProperty(['tools.paths']);
    expect(text).not.toMatch(/token|secret|password/i);
  });

  it('restore only after the native question, and never over a portable library', async () => {
    const s = setup();
    const archive = join(s.userData, 'b.nusicbackup');
    s.pick(archive);
    expect((await dispatch('backup.exportArchive', {}, 'menu')).ok).toBe(true);
    s.answer(false);
    expect((await dispatch('backup.restoreArchive', {}, 'menu')).ok).toBe(true);
    expect([s.calls.confirm, s.calls.restart]).toEqual([1, 0]);
    expect(existsSync(join(s.userData, RESTORE_DIR))).toBe(false);
    s.answer(true);
    await dispatch('backup.restoreArchive', {}, 'menu');
    expect([s.calls.confirm, s.calls.restart]).toEqual([2, 1]);
    expect(existsSync(join(s.userData, RESTORE_DIR, 'ready'))).toBe(true);

    const p = setup({ portable: true });
    p.pick(archive);
    const r = await dispatch('backup.restoreArchive', {}, 'menu');
    expect(r.ok ? null : r.error.messageKey).toBe('error.backup.portable');
    expect(p.calls.confirm).toBe(0);
  });
});
