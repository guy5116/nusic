// Applies the chosen theme (phase-6 §6.1). Its tokens go into one constructable stylesheet adopted
// on the document after tokens.css (security.md §7), so switching restyles the whole UI at once,
// without a reload. 6.4 adopts the theme's custom.css and the user's stylesheet after this one,
// and safe mode skips them (ADR-386).
import {
  BUILTIN_THEMES,
  DEFAULT_THEME,
  pickScheme,
  resolveTokens,
  schemesOf,
} from '../../shared/theme/theme';
import { useSettings } from '../stores/settings';

const sheet = new CSSStyleSheet();
document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
const systemDark = matchMedia('(prefers-color-scheme: dark)');

let applied = '';

function apply(): void {
  const s = useSettings.getState();
  const chosen = s['appearance.theme'];
  const id = BUILTIN_THEMES.has(chosen) ? chosen : DEFAULT_THEME;
  const scheme = pickScheme(
    schemesOf(id),
    systemDark.matches,
    s['appearance.timeOfDay'],
    new Date(),
  );
  if (applied === `${id}/${scheme}`) return;
  applied = `${id}/${scheme}`;
  // Values go through the CSSOM one property at a time, so none can end its declaration.
  sheet.replaceSync(':root {}');
  const rule = sheet.cssRules[0];
  if (!(rule instanceof CSSStyleRule)) return;
  rule.style.setProperty('color-scheme', scheme);
  for (const [name, value] of Object.entries(resolveTokens(id, scheme)))
    rule.style.setProperty(name, value);
  // Public theming API (THEMING.md): which theme and variant are showing.
  document.documentElement.dataset.theme = id;
  document.documentElement.dataset.scheme = scheme;
}

apply();
useSettings.subscribe(apply);
systemDark.addEventListener('change', apply);
// The time-of-day switch; a no-op unless the variant changes.
setInterval(apply, 60_000);
