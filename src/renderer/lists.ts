// The focused list (ADR-324). Track tables, Up Next, the sidebar playlists, tile grids and the
// folder tree register what their selection can do; the `list.*` commands run it on whichever has
// focus. This is also where the keymap's `listFocus` and `hasSelection` come from.
import { useLayoutEffect, useRef, type RefObject } from 'react';
import { onUiCommand } from './commands';
import { useUi } from './stores/ui';
import { addToQueue, deleteFiles, playNext, removeFromLibrary } from './views/actions';

export type ListMove = 'next' | 'previous' | 'first' | 'last';

export interface ListActions {
  /** Moves focus (and the selection, as the arrow keys do). */
  move: (to: ListMove) => void;
  hasSelection: () => boolean;
  /**
   * The selected rows' tracks: Q, Shift+Q, Edit tags, Remove from library, Delete file, and "Add
   * to playlist" in the palette.
   */
  tracks?: () => number[];
  /** Delete: out of Up Next or the playlist, or the focused playlist itself. */
  remove?: () => void;
  /** Alt+↑/↓: the selected rows one place up or down. */
  shift?: (by: -1 | 1) => void;
  /** F2. */
  rename?: () => void;
}

const lists = new WeakMap<Element, RefObject<ListActions>>();

/** Registers `el`'s actions; the latest render's closures are the ones that run. */
export function useListActions(el: RefObject<HTMLElement | null>, actions: ListActions): void {
  const ref = useRef(actions);
  // Every render: the element may mount later than the hook (a list shown after its empty state).
  useLayoutEffect(() => {
    ref.current = actions;
    const node = el.current;
    if (!node) return;
    lists.set(node, ref);
    return () => {
      lists.delete(node);
    };
  });
}

/** The list holding `el` (default: the focused element), if any. */
export function listAt(el: Element | null = document.activeElement): ListActions | undefined {
  for (let n = el; n; n = n.parentElement) {
    const found = lists.get(n);
    if (found) return found.current;
  }
  return undefined;
}

const withList = (run: (l: ListActions) => void) => (): void => {
  const l = listAt();
  if (l) run(l);
};
onUiCommand(
  'list.next',
  withList((l) => {
    l.move('next');
  }),
);
onUiCommand(
  'list.previous',
  withList((l) => {
    l.move('previous');
  }),
);
onUiCommand(
  'list.first',
  withList((l) => {
    l.move('first');
  }),
);
onUiCommand(
  'list.last',
  withList((l) => {
    l.move('last');
  }),
);
onUiCommand(
  'list.addToQueue',
  withList((l) => {
    addToQueue(l.tracks?.() ?? [], 'keybinding');
  }),
);
onUiCommand(
  'list.playNext',
  withList((l) => {
    playNext(l.tracks?.() ?? [], 'keybinding');
  }),
);
onUiCommand(
  'list.remove',
  withList((l) => l.remove?.()),
);
onUiCommand(
  'list.moveUp',
  withList((l) => l.shift?.(-1)),
);
onUiCommand(
  'list.moveDown',
  withList((l) => l.shift?.(1)),
);
onUiCommand(
  'list.rename',
  withList((l) => l.rename?.()),
);
onUiCommand(
  'list.editTags',
  withList((l) => {
    useUi.getState().editTags(l.tracks?.() ?? []);
  }),
);
onUiCommand(
  'list.removeFromLibrary',
  withList((l) => {
    removeFromLibrary(l.tracks?.() ?? [], 'keybinding');
  }),
);
onUiCommand(
  'list.deleteFile',
  withList((l) => {
    deleteFiles(l.tracks?.() ?? [], 'keybinding');
  }),
);
