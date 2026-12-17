import { existsSync, mkdtempSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { autostartFile, desktopEntry, launchCommand, syncAutostart } from './autostart';

const base = {
  env: {},
  execPath: '/opt/Nusic/nusic',
  packaged: true,
  appPath: '/x/app.asar',
} as const;

describe('launchCommand', () => {
  it('starts the AppImage file, the portable exe, the binary, or Electron with the app', () => {
    expect(launchCommand({ ...base, platform: 'linux' })).toEqual(['/opt/Nusic/nusic']);
    expect(
      launchCommand({ ...base, platform: 'linux', env: { APPIMAGE: '/home/a/Apps/N.AppImage' } }),
    ).toEqual(['/home/a/Apps/N.AppImage']);
    expect(
      launchCommand({
        ...base,
        platform: 'win32',
        execPath: 'C:\\Temp\\x\\Nusic.exe',
        env: { PORTABLE_EXECUTABLE_FILE: 'D:\\Nusic.exe' },
      }),
    ).toEqual(['D:\\Nusic.exe']);
    expect(
      launchCommand({ ...base, platform: 'linux', packaged: false, execPath: '/e/electron' }),
    ).toEqual(['/e/electron', '/x/app.asar']);
  });
});

describe('autostartFile', () => {
  it('honors an absolute XDG_CONFIG_HOME and ignores a relative one', () => {
    expect(autostartFile({ XDG_CONFIG_HOME: '/c' }, '/home/a')).toBe('/c/autostart/nusic.desktop');
    expect(autostartFile({ XDG_CONFIG_HOME: 'rel' }, '/home/a')).toBe(
      join('/home/a', '.config', 'autostart', 'nusic.desktop'),
    );
  });
});

describe('desktopEntry', () => {
  it('quotes and escapes each Exec argument per the desktop entry spec', () => {
    const entry = desktopEntry(['/home/a b/My "Apps"/$x`y`\\z 100%.AppImage']);
    // Quote rule: \" \$ \` \\ ; then the string rule doubles each backslash; % becomes %%.
    expect(entry).toContain(
      'Exec="/home/a b/My \\\\"Apps\\\\"/\\\\$x\\\\`y\\\\`\\\\\\\\z 100%%.AppImage"',
    );
    expect(entry).toContain('X-Nusic-Managed=true');
    expect(entry?.startsWith('[Desktop Entry]\n')).toBe(true);
  });

  it('refuses a path that would break the file', () => {
    expect(desktopEntry(['/a\nExec=/bin/sh'])).toBeNull();
  });
});

describe('syncAutostart', () => {
  it('writes, rewrites after a move, and removes only its own entry', async () => {
    const file = join(mkdtempSync(join(tmpdir(), 'nusic-autostart-')), 'autostart', 'n.desktop');
    expect(await syncAutostart(file, true, ['/a/N.AppImage'])).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('Exec="/a/N.AppImage"');
    expect(await syncAutostart(file, true, ['/b/N.AppImage'])).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('Exec="/b/N.AppImage"');
    expect(await syncAutostart(file, false, [])).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(await syncAutostart(file, false, [])).toBe(true); // nothing there: fine
  });

  it('leaves a file the user wrote under that name alone', async () => {
    const dir = join(mkdtempSync(join(tmpdir(), 'nusic-autostart-')), 'autostart');
    mkdirSync(dir);
    const file = join(dir, 'n.desktop');
    writeFileSync(file, '[Desktop Entry]\nExec=mine\n');
    expect(await syncAutostart(file, false, [])).toBe(true);
    expect(await syncAutostart(file, true, ['/a/N'])).toBe(false);
    expect(readFileSync(file, 'utf8')).toBe('[Desktop Entry]\nExec=mine\n');
  });
});
