// Window chrome (phase-6 §6.5, ADR-425): the frame and the backdrop the UI window is made with.
// Both are fixed when the window is made; the page says when a change waits for a restart.
// Only frame and background options here: webPreferences stay hardenedPreferences' (security.md §2).
import type { BrowserWindowConstructorOptions } from 'electron';
import { effectiveBackdrop, type Backdrop, type Chrome, type Titlebar } from '../../shared/windows';

/** Matches --surface-0 (tokens.css) so the first frame is not a white flash. */
export const BACKGROUND = '#130e0b';
const CLEAR = '#00000000';

/**
 * The backdrops this system draws. Windows 11 22H2 (build 22621) and later: Mica and Acrylic
 * (`backgroundMaterial`). macOS: vibrancy. Linux: a see-through window only on Wayland, where
 * every compositor composites; X11 may have no compositor, which Electron can't tell, so there
 * the in-page blur stands in. `ozone` is the `--ozone-platform` switch, if any.
 */
export function backdropsHere(
  platform: NodeJS.Platform,
  osRelease: string,
  env: Readonly<Record<string, string | undefined>>,
  ozone: string,
): Backdrop[] {
  const here: Backdrop[] = ['solid', 'artBlur'];
  if (platform === 'win32' && Number(osRelease.split('.')[2]) >= 22621)
    here.push('mica', 'acrylic');
  if (platform === 'darwin') here.push('vibrancy');
  const wayland = env.XDG_SESSION_TYPE === 'wayland' || Boolean(env.WAYLAND_DISPLAY);
  if (platform === 'linux' && wayland && ozone !== 'x11') here.push('transparent');
  return here;
}

export function chromeOf(titlebar: Titlebar, chosen: Backdrop, here: Backdrop[]): Chrome {
  return { titlebar, backdrop: effectiveBackdrop(chosen, here), backdrops: here };
}

type ChromeOptions = Pick<
  BrowserWindowConstructorOptions,
  | 'frame'
  | 'backgroundColor'
  | 'backgroundMaterial'
  | 'vibrancy'
  | 'visualEffectState'
  | 'transparent'
>;

/** The window options for `c`: a frame only for the system's title bar; a clear window under a material. */
export function windowChrome(c: Chrome): ChromeOptions {
  const frame = c.titlebar === 'native';
  switch (c.backdrop) {
    case 'mica':
    case 'acrylic':
      return { frame, backgroundColor: CLEAR, backgroundMaterial: c.backdrop };
    case 'vibrancy':
      return {
        frame,
        backgroundColor: CLEAR,
        vibrancy: 'under-window',
        visualEffectState: 'followWindow',
      };
    case 'transparent':
      return { frame, backgroundColor: CLEAR, transparent: true };
    case 'solid':
    case 'artBlur':
      return { frame, backgroundColor: BACKGROUND };
  }
}
