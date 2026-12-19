// Layout and behavior (phase-6 §6.5): the choices of each layout setting, the sidebar's items and
// where the panel sits. Every knob is a setting (src/shared/settings.ts); these are its pieces.
import { z } from 'zod';

/** The sidebar's links, in their default order. */
export const NAV_ITEMS = [
  'songs',
  'albums',
  'artists',
  'genres',
  'folderTree',
  'recent',
  'stats',
  'find',
  'downloads',
] as const;
export type NavItem = (typeof NAV_ITEMS)[number];
export const NavItemSchema = z.enum(NAV_ITEMS);

export const SidebarItemsSchema = z
  .array(z.strictObject({ id: NavItemSchema, hidden: z.boolean() }))
  .max(NAV_ITEMS.length);
export type SidebarItems = z.output<typeof SidebarItemsSchema>;
export const DEFAULT_SIDEBAR: SidebarItems = NAV_ITEMS.map((id) => ({ id, hidden: false }));

/** Every link once, in the saved order; one added in a later version goes at the end, shown. */
export function sidebarItems(saved: SidebarItems): SidebarItems {
  const seen = new Set<NavItem>();
  const out = saved.filter((x) => !seen.has(x.id) && seen.add(x.id));
  return [...out, ...NAV_ITEMS.filter((id) => !seen.has(id)).map((id) => ({ id, hidden: false }))];
}

/** Moves a link one place among the shown ones (hidden ones keep their places around it). */
export function moveSidebarItem(saved: SidebarItems, id: NavItem, by: -1 | 1): SidebarItems {
  const items = sidebarItems(saved);
  const shown = items.filter((x) => !x.hidden || x.id === id).map((x) => x.id);
  const to = shown[shown.indexOf(id) + by];
  if (to === undefined) return items;
  const a = items.find((x) => x.id === id);
  const b = items.find((x) => x.id === to);
  return items.map((x) => (x === a ? b : x === b ? a : x) ?? x);
}

export function toggleSidebarItem(saved: SidebarItems, id: NavItem): SidebarItems {
  return sidebarItems(saved).map((x) => (x.id === id ? { id, hidden: !x.hidden } : x));
}

/** Playlists pinned to the sidebar, at most this many. */
export const PINNED_MAX = 20;

export const PANEL_KINDS = ['queue', 'lyrics'] as const;
export type PanelKind = (typeof PANEL_KINDS)[number];
export const PANEL_POSITIONS = ['right', 'bottom', 'floating'] as const;
export type PanelPosition = (typeof PANEL_POSITIONS)[number];
/** px; the panel's width beside the content or floating, its height at the bottom or floating. */
export const PANEL_WIDTH = { min: 240, max: 720 } as const;
export const PANEL_HEIGHT = { min: 160, max: 640 } as const;

export const PanelPlaceSchema = z.strictObject({
  panel: z.enum(PANEL_KINDS).nullable(),
  position: z.enum(PANEL_POSITIONS),
  width: z.number().int().min(PANEL_WIDTH.min).max(PANEL_WIDTH.max),
  height: z.number().int().min(PANEL_HEIGHT.min).max(PANEL_HEIGHT.max),
});
export type PanelPlace = z.output<typeof PanelPlaceSchema>;
export const DEFAULT_PANEL: PanelPlace = {
  panel: null,
  position: 'right',
  width: 320,
  height: 280,
};

/** The panel as each view last had it, by `viewKey` (ADR-421). */
export const PANEL_VIEWS_MAX = 64;
export const PanelViewsSchema = z
  .record(z.string().regex(/^[a-z][a-z-]{0,31}$/), PanelPlaceSchema)
  .refine((r) => Object.keys(r).length <= PANEL_VIEWS_MAX);
export type PanelViews = z.output<typeof PanelViewsSchema>;

/** The view a route belongs to: its first segment (`/album/12` is `album`); `/` is Songs. */
export function viewKey(path: string): string {
  const first = /^\/([a-z][a-z-]{0,31})(?:\/|$)/.exec(path)?.[1];
  return first ?? 'songs';
}

export const BAR_PRESETS = ['classic', 'centered', 'minimal', 'artForward'] as const;
export const BAR_POSITIONS = ['bottom', 'top'] as const;
export const DENSITIES = ['compact', 'comfortable', 'spacious'] as const;
export type Density = (typeof DENSITIES)[number];
/** `--density`: rows (and the lists that window them) by this much. */
export const DENSITY_FACTOR: Record<Density, number> = {
  compact: 0.8,
  comfortable: 1,
  spacious: 1.25,
};
export const GRID_CAPTIONS = ['both', 'title', 'none'] as const;
export const ART_SHAPES = ['rounded', 'square', 'circle'] as const;
/** Phosphor's weights, thin to duotone. */
export const ICON_WEIGHTS = ['thin', 'light', 'regular', 'bold', 'fill', 'duotone'] as const;
/**
 * What holds the playing song's cover in Stage view and the now-playing bar (phase-7 §7.4,
 * ADR-490): the cover itself, a spinning record, a cassette, a CD, the cover ringed by progress,
 * or an imported Winamp skin drawn by Webamp (ADR-494).
 */
export const SKINS = ['cover', 'vinyl', 'cassette', 'cd', 'minimal', 'classic'] as const;
/** `auto` follows the system's reduced-motion wish. */
export const MOTIONS = ['auto', 'full', 'reduced', 'none'] as const;
/** The built-in visualizers (phase-7 §7.2, ADR-470), Milkdrop presets (ADR-477), and `none`. */
export const VISUALIZERS = [
  'none',
  'bars',
  'mirrored',
  'radial',
  'oscilloscope',
  'lissajous',
  'spectrogram',
  'particles',
  'milkdrop',
] as const;
export type VisualizerKind = Exclude<(typeof VISUALIZERS)[number], 'none'>;
/** The frame-rate cap's range: "display rate up to 144" is its top (phase-7 §7.2). */
export const VIZ_FPS_MIN = 15;
export const VIZ_FPS_MAX = 144;
/**
 * Milkdrop presets that ship: only those whose authors' terms are clear (ADR-556); a test pins the
 * count. None are, so Milkdrop isn't offered.
 */
export const MILKDROP_PRESETS: number = 0;
/** The visualizers offered: Milkdrop only with a preset to show (ADR-556). */
export const OFFERED_VISUALIZERS = VISUALIZERS.filter(
  (k) => k !== 'milkdrop' || MILKDROP_PRESETS > 0,
);
/** Auto-cycle: seconds per preset at most; 0 is off. */
export const MILKDROP_CYCLE_MAX = 600;
