// The import sheet's cards (phase-2 §2.5): one per link, keyed by the link as given. A typed or
// pasted link is looked up at once; one that came from outside (deep link, command line) or was
// dropped on the window waits, shown only, until the user presses Look up, and main confirms it
// natively before anything is contacted (security.md §4, ADR-131).
import { create } from 'zustand';
import { MAX_LINKS, type Preview } from '../../shared/import';

export type CardState = 'waiting' | 'looking' | 'ready' | 'failed';

export interface Card {
  link: string;
  state: CardState;
  /** Typed or pasted in the sheet; from a deep link or the command line; dropped on the window. */
  from: 'typed' | 'outside' | 'dropped';
  preview: Preview | null;
  /** Why the lookup failed: its code (which picks the fixes) and its message key. */
  error: { code: string; messageKey: string } | null;
  /** A playlist's entries to download, by URL. */
  picked: ReadonlySet<string>;
}

interface ImportsStore {
  cards: Card[];
}

export const useImports = create<ImportsStore>()(() => ({ cards: [] }));

const patch = (link: string, f: (c: Card) => Partial<Card>): void => {
  useImports.setState((s) => ({
    cards: s.cards.map((c) => (c.link === link ? { ...c, ...f(c) } : c)),
  }));
};

window.nusic.on('import.previewed', (preview) => {
  patch(preview.link, (c) => ({
    state: 'ready',
    preview,
    error: null,
    // The thumbnail arrives as a second event: keep what the user has picked since.
    picked: c.preview
      ? c.picked
      : new Set(preview.entries.filter((e) => !e.inLibrary).map((e) => e.url)),
  }));
});

/** Main has opened Download tools or Library folders to fix this: the sheet gets out of the way. */
export const sendsAway = (code: string | null): boolean =>
  code !== null && (/^TOOLS?_/u.test(code) || code === 'NO_MANAGED_FOLDER');

/** The http(s) links in dropped text, each once, at most MAX_LINKS; a sentence's end is not. */
export function linksIn(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"']+/giu) ?? [];
  return [...new Set(found.map((l) => l.replace(/[.,;:!?)\]]+$/u, '')))].slice(0, MAX_LINKS);
}

/**
 * Main resolves the link and answers with `import.previewed`; a refusal comes back here. A "no"
 * in main's dialog leaves the card waiting. Returns the error code, if any.
 */
export async function lookUp(link: string): Promise<string | null> {
  const card = useImports.getState().cards.find((c) => c.link === link);
  if (!card || card.state === 'looking') return null;
  patch(link, () => ({ state: 'looking', error: null }));
  const r = await window.nusic.commands.dispatch({
    id: 'import.lookUp',
    args: { url: link, ...(card.from === 'dropped' ? { dropped: true } : {}) },
    origin: 'menu',
  });
  if (r.ok) return null;
  patch(link, () =>
    r.error.code === 'DECLINED'
      ? { state: 'waiting' }
      : { state: 'failed', error: { code: r.error.code, messageKey: r.error.messageKey } },
  );
  return r.error.code;
}

/** New cards for links not already shown. Only typed links are looked up straight away. */
export function addLinks(links: string[], from: 'typed' | 'outside' | 'dropped'): string[] {
  const shown = new Set(useImports.getState().cards.map((c) => c.link));
  const fresh = [...new Set(links.map((l) => l.trim()))].filter((l) => l !== '' && !shown.has(l));
  useImports.setState((s) => ({
    cards: [
      ...s.cards,
      ...fresh.map((link) => ({
        link,
        state: 'waiting' as const,
        from,
        preview: null,
        error: null,
        picked: new Set<string>(),
      })),
    ].slice(-MAX_LINKS),
  }));
  return fresh;
}

export function removeCard(link: string): void {
  useImports.setState((s) => ({ cards: s.cards.filter((c) => c.link !== link) }));
}

export function pick(link: string, urls: readonly string[], on: boolean): void {
  patch(link, (c) => {
    const next = new Set(c.picked);
    for (const u of urls) {
      if (on) next.add(u);
      else next.delete(u);
    }
    return { picked: next };
  });
}
