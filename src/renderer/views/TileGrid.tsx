// A virtualized grid of tiles (albums, artists, genres): rows of tiles windowed against the
// content sheet, an ARIA grid with roving focus, arrow keys across and down, Enter to open.
import { defaultRangeExtractor, useVirtualizer } from '@tanstack/react-virtual';
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
} from 'react';
import { PlayIcon } from '@phosphor-icons/react';
import { useLocation } from 'wouter';
import { t } from '../../shared/i18n';
import { keymapClaims } from '../keymap';
import { useListActions } from '../lists';
import { useSetting } from '../stores/settings';
import { Art } from '../ui/Art';
import { openContextMenu, pointIn, type MenuEntry } from '../ui/ContextMenu';
import { morph } from '../ui/motion';
import { useScrollElement, useScrollMargin } from '../ui/scroll';
import styles from './Browse.module.css';

export interface Tile {
  key: string;
  title: string;
  subtitle: string;
  /** Route the tile opens. */
  href: string;
  /** Album art; tiles without art (artists, genres) show `monogram`. */
  art?: string | null;
  monogram?: string;
}

const GAP = 24;
/** Title and subtitle under the art; the title alone; none (layout.gridCaptions). */
const TEXT_H = { both: 52, title: 28, none: 0 } as const;

export function TileGrid({
  label,
  tiles,
  size,
  menu,
  kind,
}: {
  label: string;
  tiles: readonly Tile[];
  /** Target tile width in px; tiles stretch to fill the row. */
  size: number;
  menu: (tile: Tile) => MenuEntry[];
  /** `data-ui` of each tile: `album-tile`, `artist-tile`, `genre-tile`. */
  kind: string;
}): React.JSX.Element {
  const [, navigate] = useLocation();
  const grid = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const [focus, setFocus] = useState(0);
  const focusRef = useRef<HTMLElement | null>(null);
  const scroll = useScrollElement();
  const margin = useScrollMargin(grid);
  // Album grids follow the album-grid settings (phase-6 §6.5); artists and genres keep captions.
  const album = kind === 'album-tile';
  const captionSetting = useSetting('layout.gridCaptions');
  const captions = album ? captionSetting : 'both';
  const hoverPlay = useSetting('layout.gridHoverPlay') && album;
  const shape = useSetting('layout.artShape');

  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      if (e) setWidth(e.contentRect.width);
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  const cols = Math.max(1, Math.floor((width + GAP) / (size + GAP)));
  const tileW = width > 0 ? (width - GAP * (cols - 1)) / cols : size;
  const rowH = Math.round(tileW + TEXT_H[captions] + GAP);
  const rows = Math.ceil(tiles.length / cols);
  const f = Math.min(focus, Math.max(0, tiles.length - 1));
  const v = useVirtualizer({
    count: rows,
    getScrollElement: () => scroll,
    estimateSize: () => rowH,
    overscan: 2,
    scrollMargin: margin,
    // The focused tile's row stays mounted while scrolled away (the grid's tab stop).
    rangeExtractor: (range) => {
      const r = defaultRangeExtractor(range);
      const fr = Math.floor(f / cols);
      return fr >= range.count || r.includes(fr) ? r : [...r, fr].sort((a, b) => a - b);
    },
  });
  useEffect(() => {
    v.measure();
  }, [v, rowH]);

  const move = (to: number): void => {
    const i = Math.max(0, Math.min(tiles.length - 1, to));
    setFocus(i);
    v.scrollToIndex(Math.floor(i / cols), { align: 'auto' });
  };
  useLayoutEffect(() => {
    const el = grid.current?.querySelector<HTMLElement>(`[data-tile="${String(f)}"]`);
    if (el && el !== focusRef.current && grid.current?.contains(document.activeElement)) {
      el.focus({ preventScroll: true });
    }
    focusRef.current = el ?? null;
  });

  /** Opens a tile's page; an album's cover grows into the page's (phase-7 §7.5, ADR-501). */
  const open = (i: number): void => {
    const tile = tiles[i];
    if (!tile) return;
    const art = album
      ? grid.current?.querySelector<HTMLElement>(`[data-tile="${String(i)}"] [data-ui="art"]`)
      : null;
    morph(
      art,
      () => {
        navigate(tile.href);
      },
      () => document.querySelector<HTMLElement>('[data-ui="album-hero"] > [data-ui="art"]'),
    );
  };
  const openMenu = (i: number, at: { x: number; y: number }): void => {
    const tile = tiles[i];
    if (!tile) return;
    setFocus(i);
    openContextMenu(at, tile.title, menu(tile));
  };
  // Vim's j/k, gg and G (ADR-324): a row down or up, the first or the last tile.
  useListActions(grid, {
    move: (to) => {
      move({ next: f + cols, previous: f - cols, first: 0, last: tiles.length - 1 }[to]);
    },
    hasSelection: () => false,
  });
  const onKeyDown = (e: KeyboardEvent): void => {
    if (keymapClaims(e.nativeEvent)) return;
    const keys: Record<string, () => void> = {
      ArrowRight: () => {
        move(f + 1);
      },
      ArrowLeft: () => {
        move(f - 1);
      },
      ArrowDown: () => {
        move(f + cols);
      },
      ArrowUp: () => {
        move(f - cols);
      },
      Home: () => {
        move(e.ctrlKey ? 0 : f - (f % cols));
      },
      End: () => {
        move(e.ctrlKey ? tiles.length - 1 : f - (f % cols) + cols - 1);
      },
      PageDown: () => {
        move(f + cols * 3);
      },
      PageUp: () => {
        move(f - cols * 3);
      },
      Enter: () => {
        open(f);
      },
      ContextMenu: () => {
        const el = grid.current?.querySelector(`[data-tile="${String(f)}"]`);
        if (el) openMenu(f, pointIn(el));
      },
    };
    const action = e.key === 'F10' && e.shiftKey ? keys.ContextMenu : keys[e.key];
    if (!action || tiles.length === 0) return;
    e.preventDefault();
    e.stopPropagation();
    action();
  };

  return (
    <div
      ref={grid}
      role="grid"
      aria-label={label}
      aria-rowcount={rows}
      aria-colcount={cols}
      className={styles.tiles}
      data-art-shape={album ? shape : undefined}
      data-captions={captions}
      style={
        {
          height: v.getTotalSize(),
          '--tile-cols': cols,
          '--gap': `${String(GAP)}px`,
        } as CSSProperties
      }
      onKeyDown={onKeyDown}
    >
      {v.getVirtualItems().map((r) => (
        <div
          key={r.index}
          role="row"
          aria-rowindex={r.index + 1}
          className={styles.tileRow}
          style={{ transform: `translateY(${String(r.start - margin)}px)` }}
        >
          {tiles.slice(r.index * cols, r.index * cols + cols).map((tile, c) => {
            const i = r.index * cols + c;
            return (
              <div
                key={tile.key}
                role="gridcell"
                aria-colindex={c + 1}
                aria-label={tile.subtitle ? `${tile.title}, ${tile.subtitle}` : tile.title}
                tabIndex={i === f ? 0 : -1}
                data-tile={i}
                data-ui={kind}
                className={styles.tile}
                onClick={() => {
                  setFocus(i);
                  open(i);
                }}
                onContextMenu={(e) => {
                  e.preventDefault();
                  openMenu(i, { x: e.clientX, y: e.clientY });
                }}
              >
                {tile.monogram === undefined ? (
                  <div className={styles.tileArt}>
                    <Art hash={tile.art ?? null} size={256} />
                    {hoverPlay && (
                      // Pointer only: from the keyboard, the tile's menu plays it.
                      <button
                        type="button"
                        tabIndex={-1}
                        className={styles.tilePlay}
                        data-ui="tile-play"
                        aria-label={t('browse.playTile', { name: tile.title })}
                        onClick={(e) => {
                          e.stopPropagation();
                          setFocus(i);
                          for (const m of menu(tile))
                            if (m !== 'separator' && m.id === 'play' && 'run' in m) m.run();
                        }}
                      >
                        <PlayIcon weight="fill" />
                      </button>
                    )}
                  </div>
                ) : (
                  <div className={styles.monogram} aria-hidden>
                    {tile.monogram}
                  </div>
                )}
                {captions !== 'none' && <div className={styles.tileTitle}>{tile.title}</div>}
                {captions === 'both' && <div className={styles.tileSub}>{tile.subtitle}</div>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
