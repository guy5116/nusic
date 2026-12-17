export const windowKinds = ['ui', 'mini', 'engine', 'tasks'] as const;
export type WindowKind = (typeof windowKinds)[number];

/** The mini player's layouts (phase-5 §5.1): a strip, square art, text only. */
export const MINI_LAYOUTS = ['strip', 'art', 'text'] as const;
export type MiniLayout = (typeof MINI_LAYOUTS)[number];
/** Content size per layout. Wayland compositors may tile it anyway, unless a rule floats it. */
export const MINI_SIZES: Record<MiniLayout, { width: number; height: number }> = {
  strip: { width: 400, height: 84 },
  art: { width: 240, height: 240 },
  text: { width: 360, height: 44 },
};

/** The interface scale, in percent of the page's own size (window.uiScale). */
export const UI_SCALE_MIN = 75;
export const UI_SCALE_MAX = 200;

/** Window chrome (phase-6 §6.5): the app's own title bar, the system's, or none (tiling compositors). */
export const TITLEBARS = ['custom', 'native', 'none'] as const;
export type Titlebar = (typeof TITLEBARS)[number];

/**
 * What shows behind the chrome: the base color, the playing album's art blurred in the page, or a
 * system material: Mica or Acrylic (Windows 11), vibrancy (macOS), a see-through window (Linux,
 * where the compositor draws it). Each window is made with one; see `effectiveBackdrop`.
 */
export const BACKDROPS = [
  'solid',
  'artBlur',
  'mica',
  'acrylic',
  'vibrancy',
  'transparent',
] as const;
export type Backdrop = (typeof BACKDROPS)[number];
/** Drawn by the system, so set when the window is made: changing one needs a restart. */
export const SYSTEM_BACKDROPS: ReadonlySet<Backdrop> = new Set([
  'mica',
  'acrylic',
  'vibrancy',
  'transparent',
]);

/** The backdrop a window gets: a system material this system lacks falls back to the in-page blur. */
export function effectiveBackdrop(chosen: Backdrop, here: readonly Backdrop[]): Backdrop {
  return here.includes(chosen) ? chosen : 'artBlur';
}

/** The window's chrome as made, and the backdrops this system can draw. */
export interface Chrome {
  titlebar: Titlebar;
  backdrop: Backdrop;
  backdrops: Backdrop[];
}

/**
 * What the page shows for the settings `titlebar` and `backdrop` in a window made with `made`,
 * and whether a restart would show something else. The in-page backdrops switch at once.
 */
export function chromeShown(
  made: Chrome,
  titlebar: Titlebar,
  backdrop: Backdrop,
): { backdrop: Backdrop; restart: boolean } {
  const wanted = effectiveBackdrop(backdrop, made.backdrops);
  const system = SYSTEM_BACKDROPS.has(wanted) || SYSTEM_BACKDROPS.has(made.backdrop);
  const differs = wanted !== made.backdrop;
  return {
    backdrop: system ? made.backdrop : wanted,
    restart: titlebar !== made.titlebar || (system && differs),
  };
}
