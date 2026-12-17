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
