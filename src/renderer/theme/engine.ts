// Applies the chosen theme (phase-6 §6.1). Its tokens go into one constructable stylesheet adopted
// on the document after tokens.css (security.md §7), so switching restyles the whole UI at once,
// without a reload. 6.4 adopts the theme's custom.css and the user's stylesheet after this one,
// and safe mode skips them (ADR-386). While the theme editor is open it shows the draft instead
// (6.2, ADR-393).
import { SCHEME_MEDIA } from '../../shared/constants';
import {
  DEFAULT_THEME,
  pickScheme,
  resolveTokens,
  schemesOf,
  type Scheme,
  type ThemeFile,
} from '../../shared/theme/theme';
import { useSettings } from '../stores/settings';
import { useThemes } from '../stores/themes';

const sheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
const systemDark = matchMedia('(prefers-color-scheme: dark)');

/** The editor's draft: which user theme it is (null for a new one), and the variant shown. */
export interface Preview {
  id: string | null;
  file: ThemeFile;
  scheme: Scheme | null;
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
  if (preview) {
    themes.set(DRAFT, preview.file);
    return { themes, id: DRAFT, chosen };
  }
  return { themes, id: themes.has(chosen) ? chosen : DEFAULT_THEME, chosen };
}

function apply(): void {
  const { themes, id, chosen } = current();
  const { scheme } = showing();
  const tokens: Record<string, string> = resolveTokens(id, scheme, themes);
  // A pack's images, as URLs this builds from the theme's ID; never text from the theme.
  const owner = preview ? preview.id : id;
  const assets = themes.get(id)?.assets ?? {};
  for (const slot of ['background', 'grain'] as const)
    if (owner !== null && assets[slot] !== undefined)
      tokens[`--theme-${slot}`] = `url("${SCHEME_MEDIA}://theme/${owner}/${slot}")`;
  const picked = themes.has(chosen) ? chosen : DEFAULT_THEME;
  const key = JSON.stringify([picked, id, scheme, tokens]);
  if (applied === key) return;
  applied = key;
  // Values go through the CSSOM one property at a time, so none can end its declaration.
  sheet.replaceSync(':root {}');
  const rule = sheet.cssRules[0];
  if (!(rule instanceof CSSStyleRule)) return;
  rule.style.setProperty('color-scheme', scheme);
  for (const [name, value] of Object.entries(tokens)) rule.style.setProperty(name, value);
  // Public theming API (THEMING.md): which theme and variant are showing.
  document.documentElement.dataset.theme = picked;
  document.documentElement.dataset.scheme = scheme;
}

apply();
useSettings.subscribe(apply);
useThemes.subscribe(apply);
systemDark.addEventListener('change', apply);
// The time-of-day switch; a no-op unless the variant changes.
setInterval(apply, 60_000);
