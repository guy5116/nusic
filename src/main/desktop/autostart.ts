// Launch at login (phase-5 §5.1, platform-notes.md, ADR-313). Electron's login-item API doesn't
// cover Linux, so there Nusic writes an XDG autostart entry; it rewrites it at every launch, so a
// moved AppImage is followed, and it only ever removes an entry it wrote itself.
import { readFile, rm, mkdir } from 'node:fs/promises';
import { dirname, posix } from 'node:path';
import { APP_NAME, APP_SLUG } from '../../shared/constants';
import { writeFileAtomic } from '../util/atomic';

/** Marks the entry as Nusic's own, so turning the setting off never removes a user's file. */
const MARK = `X-${APP_NAME}-Managed=true`;

export interface LaunchEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  execPath: string;
  packaged: boolean;
  /** The app folder an unpackaged Electron needs as its first argument. */
  appPath: string;
}

/** What starts this install: the AppImage file, the portable .exe, or the binary itself. */
export function launchCommand(l: LaunchEnv): string[] {
  if (l.platform === 'linux' && l.env.APPIMAGE) return [l.env.APPIMAGE];
  if (l.platform === 'win32' && l.env.PORTABLE_EXECUTABLE_FILE)
    return [l.env.PORTABLE_EXECUTABLE_FILE];
  return l.packaged ? [l.execPath] : [l.execPath, l.appPath];
}

export function autostartFile(env: NodeJS.ProcessEnv, home: string): string {
  // An XDG path: POSIX on every platform (only Linux reads it).
  const config = env.XDG_CONFIG_HOME?.startsWith('/')
    ? env.XDG_CONFIG_HOME
    : posix.join(home, '.config');
  return posix.join(config, 'autostart', `${APP_SLUG}.desktop`);
}

/**
 * One Exec argument (desktop entry spec, "The Exec key"): quoted, with `"`, `` ` ``, `$` and `\`
 * escaped, `%` doubled, then the string escape that turns each `\` into `\\`.
 */
function execArg(a: string): string {
  const quoted = `"${a.replace(/["`$\\]/g, '\\$&').replaceAll('%', '%%')}"`;
  return quoted.replaceAll('\\', '\\\\');
}

/** The autostart entry, or null for a path no desktop entry can hold. */
export function desktopEntry(command: readonly string[]): string | null {
  if (command.some((a) => /[\n\r\0]/.test(a))) return null;
  return [
    '[Desktop Entry]',
    'Type=Application',
    `Name=${APP_NAME}`,
    `Exec=${command.map(execArg).join(' ')}`,
    `Icon=${APP_SLUG}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    MARK,
    '',
  ].join('\n');
}

/** Writes or removes the entry to match `on`. False when it couldn't. */
export async function syncAutostart(
  file: string,
  on: boolean,
  command: readonly string[],
): Promise<boolean> {
  const existing = await readFile(file, 'utf8').catch(() => null);
  if (!on) {
    if (existing?.includes(MARK)) await rm(file, { force: true });
    return true;
  }
  const entry = desktopEntry(command);
  if (entry === null) return false;
  // A file the user made by hand under this name is theirs: left alone.
  if (existing !== null && !existing.includes(MARK)) return false;
  if (existing === entry) return true;
  await mkdir(dirname(file), { recursive: true });
  await writeFileAtomic(file, entry, 0o644);
  return true;
}
