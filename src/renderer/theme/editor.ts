// The theme editor's state (phase-6 §6.2, ADR-393). It edits a draft theme file; every change is
// checked by ThemeFileSchema, the path a loaded theme takes, and only a valid draft is kept and
// shown. The engine previews the draft over the whole app while the editor is open.
import { create } from 'zustand';
import { t } from '../../shared/i18n';
import { parseColor, type Oklch } from '../../shared/theme/color';
import { generatePalette, harmonize, randomSeeds, type Seeds } from '../../shared/theme/palette';
import {
  BUILTIN_THEMES,
  cssTokens,
  DEFAULT_THEME,
  isSafeValue,
  resolveTokens,
  schemesOf,
  THEME_TOKENS,
  ThemeFileSchema,
  type Scheme,
  type ThemeFile,
  type ThemeToken,
  type Tokens,
} from '../../shared/theme/theme';
import { onUiCommand } from '../commands';
import { showNotice } from '../stores/notices';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { themeName, useThemes } from '../stores/themes';
import { setPreview, showing } from './engine';
import tokensCss from './tokens.css?raw';

/** Every token's Nightshift value: what a theme that leaves one out shows. */
export const BASE_TOKENS: Readonly<Record<string, string>> = cssTokens(tokensCss);

const HISTORY = 200;
/** Edits of one field this close together are one undo step (a slider's drag, typing). */
const COALESCE_MS = 1000;

interface EditorState {
  open: boolean;
  /** The theme the draft started from, and whether it is the user's (saved over) or new. */
  from: string;
  id: string | null;
  original: ThemeFile | null;
  draft: ThemeFile | null;
  /** The variant being edited, and shown. */
  scheme: Scheme;
  past: ThemeFile[];
  future: ThemeFile[];
  last: { key: string; at: number } | null;
}

export const useEditor = create<EditorState>()(() => ({
  open: false,
  from: DEFAULT_THEME,
  id: null,
  original: null,
  draft: null,
  scheme: 'dark',
  past: [],
  future: [],
  last: null,
}));

useEditor.subscribe((s) => {
  setPreview(s.open && s.draft ? { id: s.id, file: s.draft, scheme: s.scheme } : null);
});

// The editor, Up Next and the lyrics share the right-panel slot: opening one closes the others.
useEditor.subscribe((s, before) => {
  const panel = useUi.getState().panel;
  if (s.open && !before.open && panel !== null) useUi.getState().togglePanel(panel);
});
useUi.subscribe((s, before) => {
  if (s.panel !== null && s.panel !== before.panel) closeEditor();
});

/** The draft differs from the theme as it was opened (or last saved). */
export const isDirty = (s: Pick<EditorState, 'draft' | 'original'>): boolean =>
  JSON.stringify(s.draft) !== JSON.stringify(s.original);

// The editor edits the theme showing: picking another (or saving a new one, or deleting this one)
// starts over on it. Unsaved changes are dropped, with a notice.
useSettings.subscribe((now, before) => {
  if (now['appearance.theme'] === before['appearance.theme']) return;
  const s = useEditor.getState();
  if (!s.draft) return;
  if (isDirty(s))
    showNotice({
      level: 'info',
      messageKey: 'themeEditor.discarded',
      params: { name: s.draft.name },
    });
  if (s.open) startEditing(true);
  else useEditor.setState({ draft: null, original: null });
});

/** A copy with an own (empty) variant for each of `schemes`, so edits stay in one variant. */
function withVariants(file: ThemeFile, schemes: readonly Scheme[]): ThemeFile {
  const out = { ...file };
  for (const s of schemes) out[s] ??= {};
  return out;
}

/**
 * Opens the editor on the theme showing. A built-in theme starts a new theme that extends it; a
 * user theme is edited in place. A draft left open on the same theme is picked up again.
 */
export function startEditing(fresh = false): void {
  const all = useThemes.getState().all;
  const chosen = useSettings.getState()['appearance.theme'];
  const from = all.has(chosen) ? chosen : DEFAULT_THEME;
  const s = useEditor.getState();
  if (!fresh && s.draft && s.from === from) {
    useEditor.setState({ open: true });
    return;
  }
  const own = !BUILTIN_THEMES.has(from);
  const file: ThemeFile = own
    ? (all.get(from) ?? { format: 1, name: from })
    : {
        format: 1,
        name: t('themeEditor.newName', { name: themeName(from, undefined) }),
        extends: from,
      };
  const draft = withVariants(file, schemesOf(from, all));
  useEditor.setState({
    open: true,
    from,
    id: own ? from : null,
    original: draft,
    draft,
    scheme: showing().scheme,
    past: [],
    future: [],
    last: null,
  });
}

export function closeEditor(): void {
  useEditor.setState({ open: false });
}

/** Keeps `next` if the schema takes it. `key` groups quick edits of one field into one step. */
function commit(next: ThemeFile, key: string | null): boolean {
  const parsed = ThemeFileSchema.safeParse(next);
  const s = useEditor.getState();
  if (!parsed.success || !s.draft) return false;
  const now = Date.now();
  const merge = key !== null && s.last?.key === key && now - s.last.at < COALESCE_MS;
  useEditor.setState({
    draft: parsed.data,
    past: merge ? s.past : [...s.past, s.draft].slice(-HISTORY),
    future: [],
    last: key === null ? null : { key, at: now },
  });
  return true;
}

/** Why a value was refused, as an i18n key; null when it was applied. */
export type EditProblem = 'themeEditor.error.value' | 'themeEditor.error.color' | null;

/** Sets a token in the variant being edited; null removes the variant's own value. */
export function setToken(name: ThemeToken, value: string | null): EditProblem {
  const { draft, scheme } = useEditor.getState();
  if (!draft) return null;
  const others = Object.entries(draft[scheme]?.tokens ?? {}).filter(([k]) => k !== name);
  const tokens: Tokens = Object.fromEntries(value === null ? others : [...others, [name, value]]);
  if (commit({ ...draft, [scheme]: { ...draft[scheme], tokens } }, name)) return null;
  return value !== null && THEME_TOKENS[name] === 'color' && isSafeValue(value)
    ? 'themeEditor.error.color'
    : 'themeEditor.error.value';
}

export function setName(name: string): boolean {
  const { draft } = useEditor.getState();
  return draft ? commit({ ...draft, name }, 'name') : false;
}

/** Colors from the palette generator, over the variant's own. */
function setColors(tokens: Tokens): void {
  const { draft, scheme } = useEditor.getState();
  if (!draft) return;
  commit(
    { ...draft, [scheme]: { ...draft[scheme], tokens: { ...draft[scheme]?.tokens, ...tokens } } },
    null,
  );
}

export function undo(): void {
  const s = useEditor.getState();
  const prev = s.past.at(-1);
  if (!s.open || !prev || !s.draft) return;
  useEditor.setState({
    draft: prev,
    past: s.past.slice(0, -1),
    future: [s.draft, ...s.future],
    last: null,
  });
}

export function redo(): void {
  const s = useEditor.getState();
  const next = s.future[0];
  if (!s.open || !next || !s.draft) return;
  useEditor.setState({
    draft: next,
    past: [...s.past, s.draft],
    future: s.future.slice(1),
    last: null,
  });
}

/** Back to the theme as it was opened; undo brings the edits back. */
export function revert(): void {
  const { original } = useEditor.getState();
  if (original) commit(original, null);
}

export function setScheme(scheme: Scheme): void {
  useEditor.setState({ scheme, last: null });
}

/** Every token's value in the variant being edited: the draft's, its parents', or the base. */
export function draftTokens(
  draft: ThemeFile,
  scheme: Scheme,
  all: ReadonlyMap<string, ThemeFile> = useThemes.getState().all,
): Record<string, string> {
  const themes = new Map(all).set('#draft', draft);
  return { ...BASE_TOKENS, ...resolveTokens('#draft', scheme, themes) };
}

// ---- The palette generator (phase-6 §6.1, ADR-381) ------------------------------------------

const FALLBACK: Oklch = { l: 0.75, c: 0.12, h: 60, alpha: 1 };

/** Seeds from the draft: its accent, its panel as the neutral, its focus ring as a second accent. */
function seedsOf(tokens: Readonly<Record<string, string>>): Seeds {
  const color = (name: string): Oklch =>
    parseColor(tokens[name] ?? '', (n) => tokens[n]) ?? FALLBACK;
  const panel = color('--surface-1');
  return [color('--accent'), { ...panel, l: 0.5, alpha: 1 }, color('--focus-ring')];
}

export function generate(how: 'seeds' | 'harmonize' | 'random'): void {
  const { draft, scheme } = useEditor.getState();
  if (!draft) return;
  const seeds = how === 'random' ? randomSeeds() : seedsOf(draftTokens(draft, scheme));
  setColors(generatePalette(how === 'harmonize' ? harmonize(seeds) : seeds, scheme).tokens);
}

/**
 * Saves the draft. Main then shows the saved theme, which the editor goes on editing. The draft
 * counts as saved from the start: main's `settings.changed` for a new theme may come before or
 * after its reply, and must not find unsaved changes to drop.
 */
export async function save(): Promise<boolean> {
  const { draft, id, original } = useEditor.getState();
  if (!draft) return false;
  useEditor.setState({ original: draft });
  const r = await window.nusic.commands.dispatch({
    id: 'theme.save',
    args: { id, file: draft },
    origin: 'menu',
  });
  if (!r.ok && useEditor.getState().original === draft) useEditor.setState({ original });
  return r.ok;
}

onUiCommand('theme.edit', () => {
  startEditing();
});
onUiCommand('theme.undo', undo);
onUiCommand('theme.redo', redo);
