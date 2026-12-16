// Folders (phase-1 §1.3): the library roots as a tree beside the tracks of the selected folder,
// subfolders included. The tree is an ARIA tree, virtualized in its own pane; selection follows
// focus.
import { CaretDownIcon, CaretRightIcon } from '@phosphor-icons/react';
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { t } from '../../shared/i18n';
import { ok } from '../../shared/result';
import { keymapClaims } from '../keymap';
import { useListActions } from '../lists';
import { useLibraryData } from '../stores/library';
import { openContextMenu, pointIn } from '../ui/ContextMenu';
import { collectionMenu, context } from './actions';
import { PlayButton } from './Browse';
import { EmptyLibrary } from './Library';
import { rowHeight, TrackTable } from './TrackTable';
import { buildTree, visibleNodes, type FolderNode } from './tree';
import styles from './Browse.module.css';

export function FolderTree(): React.JSX.Element {
  const data = useLibraryData('folders', () => window.nusic.library.folders({}));
  const { roots, byKey } = useMemo(() => buildTree(data?.roots ?? []), [data]);
  // `null` until the user opens or closes something: roots start open.
  const [opened, setOpened] = useState<ReadonlySet<string> | null>(null);
  const open = opened ?? new Set(roots.map((r) => r.key));
  const flat = visibleNodes(roots, open);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = (selectedKey === null ? undefined : byKey.get(selectedKey)) ?? roots[0];
  const tracks = useLibraryData(`folder:${selected?.key ?? ''}`, () =>
    selected
      ? window.nusic.library.list({
          source: { kind: 'folder', rootId: selected.rootId, dir: selected.dir },
        })
      : Promise.resolve(ok({ ids: [] as number[] })),
  );

  const pane = useRef<HTMLDivElement>(null);
  const [itemH] = useState(() => rowHeight('--tree-row-height'));
  const index = selected ? flat.findIndex((n) => n.key === selected.key) : -1;
  const v = useVirtualizer({
    count: flat.length,
    getScrollElement: () => pane.current,
    estimateSize: () => itemH,
    overscan: 10,
    // The selected folder (the tree's tab stop) stays mounted while scrolled away.
    rangeExtractor: (range) => {
      const r = defaultRangeExtractor(range);
      return index < 0 || index >= range.count || r.includes(index)
        ? r
        : [...r, index].sort((a, b) => a - b);
    },
  });
  useLayoutEffect(() => {
    const el = pane.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (el && pane.current?.contains(document.activeElement)) el.focus({ preventScroll: true });
  }, [index, selectedKey]);

  const toggle = (n: FolderNode, to = !open.has(n.key)): void => {
    const next = new Set(open);
    if (to) next.add(n.key);
    else next.delete(n.key);
    setOpened(next);
  };
  const choose = (n: FolderNode | undefined): void => {
    if (!n) return;
    setSelectedKey(n.key);
    const i = flat.indexOf(n);
    if (i >= 0) v.scrollToIndex(i, { align: 'auto' });
  };
  const menu = (n: FolderNode, at: { x: number; y: number }): void => {
    setSelectedKey(n.key);
    openContextMenu(
      at,
      n.name,
      collectionMenu({ kind: 'folder', rootId: n.rootId, dir: n.dir }, context('folder', n.name)),
    );
  };
  // Vim's j/k, gg and G (ADR-324).
  useListActions(pane, {
    move: (to) => {
      choose(flat[{ next: index + 1, previous: index - 1, first: 0, last: flat.length - 1 }[to]]);
    },
    hasSelection: () => false,
  });
  const onKeyDown = (e: React.KeyboardEvent): void => {
    const n = flat[index];
    if (!n || keymapClaims(e.nativeEvent)) return;
    const keys: Record<string, () => void> = {
      ArrowDown: () => {
        choose(flat[index + 1]);
      },
      ArrowUp: () => {
        choose(flat[index - 1]);
      },
      Home: () => {
        choose(flat[0]);
      },
      End: () => {
        choose(flat[flat.length - 1]);
      },
      ArrowRight: () => {
        if (n.children.length === 0) return;
        if (open.has(n.key)) choose(n.children[0]);
        else toggle(n, true);
      },
      ArrowLeft: () => {
        if (n.children.length > 0 && open.has(n.key)) toggle(n, false);
        else choose(n.parent === null ? undefined : byKey.get(n.parent));
      },
      Enter: () => {
        if (n.children.length > 0) toggle(n);
      },
      ContextMenu: () => {
        const el = pane.current?.querySelector('[aria-selected="true"]');
        if (el) menu(n, pointIn(el));
      },
    };
    const action = e.key === 'F10' && e.shiftKey ? keys.ContextMenu : keys[e.key];
    if (!action) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  };

  if (data !== undefined && roots.length === 0) {
    return (
      <div className={styles.view} data-ui="folder-tree-view">
        <h1 className={styles.heading}>{t('nav.folderTree')}</h1>
        <EmptyLibrary />
      </div>
    );
  }
  const ids = tracks?.ids ?? [];
  const source = context('folder', selected?.name ?? '');
  return (
    <div className={styles.view} data-ui="folder-tree-view">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('nav.folderTree')}</h1>
        {ids.length > 0 && (
          <>
            <span className={styles.count}>{t('browse.songs', { count: ids.length })}</span>
            <PlayButton ids={ids} source={source} />
          </>
        )}
      </header>
      <div className={styles.split}>
        <div
          ref={pane}
          role="tree"
          aria-label={t('nav.folderTree')}
          className={styles.tree}
          data-ui="folder-tree"
          onKeyDown={onKeyDown}
        >
          <div style={{ position: 'relative', height: v.getTotalSize() }}>
            {v.getVirtualItems().map((it) => {
              const n = flat[it.index];
              if (!n) return null;
              const isOpen = open.has(n.key);
              const isSelected = n.key === selected?.key;
              return (
                <div
                  key={n.key}
                  role="treeitem"
                  aria-level={n.level + 1}
                  aria-posinset={n.pos}
                  aria-setsize={n.siblings}
                  aria-expanded={n.children.length > 0 ? isOpen : undefined}
                  aria-selected={isSelected}
                  tabIndex={isSelected || (index < 0 && it.index === 0) ? 0 : -1}
                  data-ui="folder-tree-item"
                  data-state={isSelected ? 'selected' : 'idle'}
                  className={styles.treeItem}
                  style={
                    {
                      transform: `translateY(${String(it.start)}px)`,
                      '--level': n.level,
                    } as CSSProperties
                  }
                  onClick={() => {
                    setSelectedKey(n.key);
                  }}
                  onDoubleClick={() => {
                    if (n.children.length > 0) toggle(n);
                  }}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    menu(n, { x: e.clientX, y: e.clientY });
                  }}
                >
                  <span
                    className={styles.twisty}
                    aria-hidden
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(n);
                    }}
                  >
                    {n.children.length > 0 && (isOpen ? <CaretDownIcon /> : <CaretRightIcon />)}
                  </span>
                  <span className={styles.treeName}>{n.name}</span>
                  <span className={styles.count}>{n.count.toLocaleString()}</span>
                </div>
              );
            })}
          </div>
        </div>
        {selected && ids.length > 0 && (
          <TrackTable key={selected.key} ids={ids} label={selected.name} source={source} />
        )}
      </div>
    </div>
  );
}
