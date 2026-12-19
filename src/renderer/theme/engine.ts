// Applies the chosen theme (phase-6 §6.1). Its tokens go into one constructable stylesheet adopted
// on the document after tokens.css (security.md §7), so switching restyles the whole UI at once,
// without a reload. While the theme editor is open it shows the draft instead (6.2, ADR-393).
// Dynamic color (6.3) is a second sheet over the theme's: the desktop palette's layer, then the
// playing album's art. Neither shows while the editor previews a draft (ADR-403). Last come the
// theme's custom.css and the user's stylesheet (6.4, ADR-411), as text main checked and each
// sheet's `replaceSync` takes (it drops @import). In safe mode main sends neither. The user's
// fonts, type size, numerals and density (6.5) go into the theme's sheet after its tokens, and
// `data-motion` on the root says how much moves (ADR-424, ADR-426). While a security prompt drawn
// in the page shows, none of that applies but the user's type settings: the default theme, no
// layers, no theme or user stylesheet (security.md §7, ADR-545).
import { useLayoutEffect } from 'react';
import { create } from 'zustand';
import { SCHEME_MEDIA } from '../../shared/constants';
import { DENSITY_FACTOR } from '../../shared/layout';
import { artLayer, type Swatch } from '../../shared/theme/art';
import { appearanceTokens } from '../../shared/theme/fonts';
import { UserCssSchema, type UserCss } from '../../shared/theme/css';
import {
  DesktopPaletteSchema,
  desktopLayer,
  type DesktopPalette,
} from '../../shared/theme/desktop';
import {
  cssTokens,
  DEFAULT_THEME,
  pickScheme,
  resolveTokens,
  schemesOf,
  type Scheme,
  type ThemeFile,
  type Tokens,
} from '../../shared/theme/theme';
import { usePlayer } from '../stores/player';
import { useSettings } from '../stores/settings';
import { useThemes } from '../stores/themes';
import tokensCss from './tokens.css?raw';

/** Every token's Nightshift value: what a theme that leaves one out shows. */
export const BASE_TOKENS: Readonly<Record<string, string>> = cssTokens(tokensCss);

const sheet = new CSSStyleSheet();
const layerSheet = new CSSStyleSheet();
const themeCssSheet = new CSSStyleSheet();
const userCssSheet = new CSSStyleSheet();
document.adoptedStyleSheets = [
  ...document.adoptedStyleSheets,
  sheet,
  layerSheet,
  themeCssSheet,
  userCssSheet,
];
const systemDark = matchMedia('(prefers-color-scheme: dark)');
const systemCalm = matchMedia('(prefers-reduced-motion: reduce)');

/** How much moves: the setting, or the system's wish when it follows the system (ADR-426). */
export function motion(): 'full' | 'reduced' | 'none' {
  const m = useSettings.getState()['appearance.motion'];
  return m === 'auto' ? (systemCalm.matches ? 'reduced' : 'full') : m;
}

/** The editor's draft: which user theme it is (null for a new one), and the variant shown. */
export interface Preview {
  id: string | null;
  file: ThemeFile;
  scheme: Scheme | null;
}

/** Security prompts showing in the page (ADR-545); while any is, no theme or stylesheet applies. */
let prompts = 0;

/**
 * Shows the default theme, without dynamic color, theme CSS or the user's stylesheet, while the
 * calling component is mounted and `on`: a theme can then neither hide nor disguise the prompt it
 * draws (security.md §7). Applied before the first paint.
 */
export function useUnthemed(on = true): void {
  useLayoutEffect(() => {
    if (!on) return;
    prompts++;
    apply();
    applyUserCss();
    return () => {
      prompts--;
      apply();
      applyUserCss();
    };
  }, [on]);
}

/** The draft's key in the theme map; no theme ID can look like it. */
const DRAFT = '#draft';
let preview: Preview | null = null;
let applied = '';

/** Shows a draft over the chosen theme, or the chosen theme again (null). */
export function setPreview(p: Preview | null): void {
  preview = p;
  apply();
}

/** The variants and the variant showing now, for the theme `id` (or the draft) in `themes`. */
export function showing(): { schemes: Scheme[]; scheme: Scheme } {
  const { themes, id } = current();
  const schemes = schemesOf(id, themes);
  const s = useSettings.getState();
  const scheme =
    preview?.scheme && schemes.includes(preview.scheme)
      ? preview.scheme
      : pickScheme(schemes, systemDark.matches, s['appearance.timeOfDay'], new Date());
  return { schemes, scheme };
}

function current(): { themes: Map<string, ThemeFile>; id: string; chosen: string } {
  const themes = new Map(useThemes.getState().all);
  const chosen = useSettings.getState()['appearance.theme'];
  if (prompts > 0) return { themes, id: DEFAULT_THEME, chosen: DEFAULT_THEME };
  if (preview) {
    themes.set(DRAFT, preview.file);
    return { themes, id: DRAFT, chosen };
  }
  return { themes, id: themes.has(chosen) ? chosen : DEFAULT_THEME, chosen };
}

// ---- The user's stylesheet (phase-6 §6.4) ------------------------------------------------------

/** The user's stylesheet: its file's name, checked text, and why the last read was refused. */
export const useUserCss = create<UserCss>()(() => ({ name: null, css: null, problem: null }));
const setUserCss = (v: unknown): void => {
  const parsed = UserCssSchema.safeParse(v);
  if (parsed.success) useUserCss.setState(parsed.data, true);
};
window.nusic.on('customCss.changed', setUserCss);
/** Resolves once the user's stylesheet is in, so the first frame already has it. */
export const userCssLoaded: Promise<void> = window.nusic.customCss
  .get({})
  .then((r) => {
    if (r.ok) setUserCss(r.value);
  })
  .catch(() => undefined);
let userCssText = '';
const applyUserCss = (): void => {
  const text = prompts > 0 ? '' : (useUserCss.getState().css ?? '');
  if (text === userCssText) return;
  userCssText = text;
  userCssSheet.replaceSync(text);
};
applyUserCss();
useUserCss.subscribe(applyUserCss);

// ---- Dynamic color (phase-6 §6.3) ------------------------------------------------------------

/** The synced desktop palette file: its name, colors, and why the last read failed. */
export const useDesktopPalette = create<DesktopPalette>()(() => ({
  name: null,
  colors: {},
  problem: null,
}));
const setDesktop = (v: unknown): void => {
  const parsed = DesktopPaletteSchema.safeParse(v);
  if (parsed.success) useDesktopPalette.setState(parsed.data, true);
};
window.nusic.on('desktopPalette.changed', setDesktop);
/** Resolves once the desktop palette is in, so a synced one is in the first frame too. */
export const desktopPaletteLoaded: Promise<void> = window.nusic.desktopPalette
  .get({})
  .then((r) => {
    if (r.ok) setDesktop(r.value);
  })
  .catch(() => undefined);

/** The playing track's cover, if it has one. */
const coverHash = (): string | null => {
  const { queue, tracks } = usePlayer.getState();
  return queue.current === null ? null : (tracks[queue.current]?.art ?? null);
};
// ponytail: kept for the session; a few bytes per album played.
const palettes = new Map<string, readonly Swatch[]>();
/** Covers main had no palette for, and when: one whose thumbnail isn't made yet gets one later. */
const missed = new Map<string, number>();
/** How long "no palette" stands before main is asked again (the minute's re-apply asks). */
const RETRY_MS = 30_000;
const asking = new Set<string>();
/** A cover's palette: known, null for none (yet), or undefined while main is asked first. */
function swatchesOf(hash: string): readonly Swatch[] | null | undefined {
  const known = palettes.get(hash);
  if (known) return known;
  const at = missed.get(hash);
  if (at !== undefined && Date.now() - at < RETRY_MS) return null;
  if (!asking.has(hash)) {
    asking.add(hash);
    void window.nusic.covers
      .palette({ hash })
      .catch(() => null)
      .then((r) => {
        asking.delete(hash);
        const swatches = r?.ok ? r.value.swatches : null;
        if (swatches) palettes.set(hash, swatches);
        else missed.set(hash, Date.now());
        apply();
      });
  }
  return at === undefined ? undefined : null;
}

/** Tokens the art layer animates between tracks, registered as colors so they interpolate. */
const ANIMATED = [
  '--accent',
  '--accent-contrast',
  '--selection',
  '--surface-0',
  '--surface-1',
  '--surface-2',
  '--surface-3',
] as const;
const ANIMATED_CSS = [
  ...ANIMATED.map(
    (t) => `@property ${t} { syntax: '<color>'; inherits: true; initial-value: transparent; }`,
  ),
  `:root { transition: ${ANIMATED.map((t) => `${t} var(--dur-art) var(--ease-out)`).join(', ')}; }`,
].join('\n');

interface Layers {
  tokens: Tokens;
  /** The desktop palette's scheme, when it brings one. */
  scheme: Scheme | null;
  animated: boolean;
}
const NO_LAYERS: Layers = { tokens: {}, scheme: null, animated: false };
let layers = NO_LAYERS;
let layersKey = '';
/** The palette the art layer was last made from; it stays while a new cover's is on its way. */
let lastSwatches: readonly Swatch[] | null = null;

/** The desktop palette's layer, then the art's, over the theme's tokens; memoized. */
function dynamicLayers(theme: Tokens, scheme: Scheme, picked: string): Layers {
  if (preview || prompts > 0) return NO_LAYERS;
  const s = useSettings.getState();
  const strength = s['appearance.artColor'][picked] ?? 'off';
  const hash = strength === 'off' ? null : coverHash();
  const fetched = hash === null ? null : swatchesOf(hash);
  const swatches = fetched === undefined ? lastSwatches : fetched;
  lastSwatches = swatches;
  const desktop = useDesktopPalette.getState().colors;
  const map = s['appearance.desktopPaletteMap'];
  const key = JSON.stringify([theme, scheme, strength, swatches, desktop, map]);
  if (key === layersKey) return layers;
  layersKey = key;
  const full = { ...BASE_TOKENS, ...theme };
  const synced = desktopLayer(full, desktop, map);
  const under = synced ? { ...full, ...synced.tokens } : full;
  const art = swatches ? artLayer(under, swatches, strength) : {};
  layers = {
    tokens: { ...synced?.tokens, ...art },
    scheme: synced?.scheme ?? null,
    animated: strength !== 'off',
  };
  return layers;
}

let animated = false;
let themeCssText = '';

function apply(): void {
  const { themes, id, chosen } = current();
  const { scheme: variant } = showing();
  const tokens: Record<string, string> = resolveTokens(id, variant, themes);
  // A pack's images, as URLs this builds from the theme's ID; never text from the theme.
  const owner = prompts > 0 ? null : preview ? preview.id : id;
  const assets = themes.get(id)?.assets ?? {};
  for (const slot of ['background', 'grain'] as const)
    if (owner !== null && assets[slot] !== undefined)
      tokens[`--theme-${slot}`] = `url("${SCHEME_MEDIA}://theme/${owner}/${slot}")`;
  // Its stylesheet (6.4), by the same owner: a draft shows the stylesheet of the theme it edits.
  const css = (owner === null ? undefined : useThemes.getState().css.get(owner)) ?? '';
  if (css !== themeCssText) {
    themeCssText = css;
    themeCssSheet.replaceSync(css);
  }
  const s = useSettings.getState();
  Object.assign(
    tokens,
    appearanceTokens(
      {
        pairing: s['appearance.fontPairing'],
        ui: s['appearance.fontUi'],
        display: s['appearance.fontDisplay'],
        size: s['appearance.fontSize'],
        tabular: s['appearance.tabularNumerals'],
        density: DENSITY_FACTOR[s['layout.density']],
      },
      { ...BASE_TOKENS, ...tokens },
      BASE_TOKENS,
    ),
  );
  document.documentElement.dataset.motion = motion();
  const picked = themes.has(chosen) ? chosen : DEFAULT_THEME;
  const extra = dynamicLayers(tokens, variant, picked);
  const scheme = extra.scheme ?? variant;
  const key = JSON.stringify([picked, id, scheme, tokens, extra]);
  if (applied === key) return;
  applied = key;
  // Values go through the CSSOM one property at a time, so none can end its declaration.
  sheet.replaceSync(':root {}');
  const rule = sheet.cssRules[0];
  if (!(rule instanceof CSSStyleRule)) return;
  rule.style.setProperty('color-scheme', variant);
  for (const [name, value] of Object.entries(tokens)) rule.style.setProperty(name, value);
  // The layers' sheet is rebuilt only when animation starts or stops: values change in place, so
  // the registered colors transition from the last track's (reduced motion: global.css).
  if (extra.animated !== animated || layerSheet.cssRules.length === 0) {
    animated = extra.animated;
    layerSheet.replaceSync(`${animated ? ANIMATED_CSS : ''}\n:root {}`);
  }
  const top = layerSheet.cssRules[layerSheet.cssRules.length - 1];
  if (!(top instanceof CSSStyleRule)) return;
  for (const name of [...top.style])
    if (name.startsWith('--') || name === 'color-scheme') top.style.removeProperty(name);
  if (extra.scheme) top.style.setProperty('color-scheme', extra.scheme);
  for (const [name, value] of Object.entries(extra.tokens)) top.style.setProperty(name, value);
  // Public theming API (THEMING.md): which theme and variant are showing.
  document.documentElement.dataset.theme = picked;
  document.documentElement.dataset.scheme = scheme;
}

apply();
useSettings.subscribe(apply);
useThemes.subscribe(apply);
useDesktopPalette.subscribe(apply);
let shownCover = coverHash();
usePlayer.subscribe(() => {
  const hash = coverHash();
  if (hash === shownCover) return;
  shownCover = hash;
  apply();
});
systemDark.addEventListener('change', apply);
systemCalm.addEventListener('change', apply);
// The time-of-day switch; a no-op unless the variant changes.
setInterval(apply, 60_000);
