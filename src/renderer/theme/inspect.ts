// The token inspector (phase-6 §6.2): which theme tokens style an element. It reads the page's own
// stylesheets: the tokens named by every rule that matches the element, and by the inherited
// properties (text color, fonts) of rules that match its ancestors, nearest first.
import { THEME_TOKENS, type ThemeToken } from '../../shared/theme/theme';

const INHERITED = new Set([
  'color',
  'font',
  'font-family',
  'font-size',
  'font-weight',
  'font-variant-numeric',
  'letter-spacing',
  'line-height',
  'scrollbar-color',
]);

const isToken = (name: string): name is ThemeToken => Object.hasOwn(THEME_TOKENS, name);

function* styleRules(rules: CSSRuleList): Generator<CSSStyleRule> {
  for (const rule of Array.from(rules)) {
    if (rule instanceof CSSMediaRule && !matchMedia(rule.conditionText).matches) continue;
    if (rule instanceof CSSStyleRule) yield rule;
    else if (rule instanceof CSSGroupingRule) yield* styleRules(rule.cssRules);
  }
}

/** Declarations as written, shorthands kept: a longhand of `background: var(…)` reads as ''. */
const declarations = (rule: CSSStyleRule): [string, string][] =>
  [...rule.style.cssText.matchAll(/([a-z0-9-]+)\s*:\s*([^;]+)/g)].map((m) => [
    m[1] ?? '',
    m[2] ?? '',
  ]);

export function tokensFor(el: Element): ThemeToken[] {
  const rules = [...Array.from(document.styleSheets), ...document.adoptedStyleSheets].flatMap(
    (sheet) => {
      try {
        return [...styleRules(sheet.cssRules)];
      } catch {
        return []; // a sheet that can't be read
      }
    },
  );
  const found = new Set<ThemeToken>();
  /** Inherited properties a nearer element already sets. */
  const settled = new Set<string>();
  for (let node: Element | null = el; node; node = node.parentElement) {
    const here = new Set<string>();
    for (const rule of rules) {
      let hit = false;
      try {
        hit = node.matches(rule.selectorText);
      } catch {
        // a selector `matches` can't take (pseudo-elements)
      }
      if (!hit) continue;
      for (const [prop, value] of declarations(rule)) {
        if (prop.startsWith('--')) continue; // the tokens themselves, on :root
        if (node !== el && (!INHERITED.has(prop) || settled.has(prop))) continue;
        here.add(prop);
        for (const m of value.matchAll(/var\(\s*(--[a-z0-9-]+)/g))
          if (isToken(m[1] ?? '')) found.add(m[1] as ThemeToken);
      }
    }
    for (const prop of here) if (INHERITED.has(prop)) settled.add(prop);
  }
  return [...found];
}
