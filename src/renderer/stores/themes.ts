// Every theme the window can show: the built-in ones, bundled, and the user's, from main
// (phase-6 §6.2). Main validated each user theme; this checks it again at the boundary.
import { create } from 'zustand';
import { UserThemesSchema } from '../../shared/ipc/contract';
import { t } from '../../shared/i18n';
import { BUILTIN_THEMES, type ThemeFile } from '../../shared/theme/theme';

interface ThemesState {
  /** Built-in themes first, in menu order, then the user's. */
  all: ReadonlyMap<string, ThemeFile>;
}

export const useThemes = create<ThemesState>()(() => ({ all: BUILTIN_THEMES }));

function set(payload: unknown): void {
  const parsed = UserThemesSchema.safeParse(payload);
  if (!parsed.success) return;
  useThemes.setState({
    all: new Map([...BUILTIN_THEMES, ...parsed.data.themes.map((x) => [x.id, x.file] as const)]),
  });
}

window.nusic.on('themes.changed', set);
/** Resolves once the user's themes are in (or failed to load), so a saved one paints first. */
export const themesLoaded: Promise<void> = window.nusic.themes
  .list({})
  .then((r) => {
    if (r.ok) set(r.value);
  })
  .catch(() => undefined);

/** A built-in theme's translated name, or the name a user gave theirs. */
export const themeName = (id: string, file: ThemeFile | undefined): string =>
  BUILTIN_THEMES.has(id) ? t(`theme.${id}`) : (file?.name ?? id);
