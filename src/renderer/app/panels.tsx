// The panel's place (phase-6 §6.5, ADR-421): right of the content, under it or floating over it,
// resizable, and remembered per view. A view with no place saved keeps what showed before it.
import { SquareHalfIcon } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { useLocation } from 'wouter';
import { t } from '../../shared/i18n';
import {
  PANEL_HEIGHT,
  PANEL_POSITIONS,
  PANEL_VIEWS_MAX,
  PANEL_WIDTH,
  viewKey,
} from '../../shared/layout';
import { runCommand } from '../commands';
import { useApp } from '../stores/app';
import { setSetting, useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { useEditor } from '../theme/editor';
import { MenuButton, MenuItem } from '../ui/controls';
import styles from './RightPanel.module.css';

/** Saves the panel as it is for the view showing. Safe mode shows the defaults and saves none. */
export function rememberPanel(): void {
  if (useApp.getState().safeMode) return;
  const { panel, place } = useUi.getState();
  const view = viewKey(window.location.hash.slice(1));
  const others = Object.entries(useSettings.getState()['layout.panels'])
    .filter(([k]) => k !== view)
    .slice(-(PANEL_VIEWS_MAX - 1));
  setSetting('layout.panels', { ...Object.fromEntries(others), [view]: { panel, ...place } });
}

/** Shows the panel as the view last had it. The theme editor, while open, keeps the slot. */
export function usePanelMemory(): void {
  const [location] = useLocation();
  const saved = useSettings((s) => {
    const all = s['layout.panels'];
    const view = viewKey(location);
    return Object.hasOwn(all, view) ? all[view] : undefined;
  });
  useEffect(() => {
    if (!saved || useEditor.getState().open) return;
    const { panel, ...place } = saved;
    useUi.setState({ panel, place });
  }, [saved]);
}

const clamp = (v: number, r: { min: number; max: number }): number =>
  Math.min(r.max, Math.max(r.min, Math.round(v)));
const STEP = 16;

/**
 * The panel's edge toward the content: dragged, or focused and moved with the arrow keys, it
 * resizes the panel (the window-splitter pattern). `x` sets the width, `y` the height.
 */
export function PanelResizer({ axis }: { axis: 'x' | 'y' }): React.JSX.Element {
  const key = axis === 'x' ? 'width' : 'height';
  const range = axis === 'x' ? PANEL_WIDTH : PANEL_HEIGHT;
  const value = useUi((s) => s.place[key]);
  const drag = useRef<{ from: number; start: number } | null>(null);
  const set = (v: number): void => {
    useUi.setState((s) => ({ place: { ...s.place, [key]: clamp(v, range) } }));
  };
  const at = (e: React.PointerEvent): number => (axis === 'x' ? e.clientX : e.clientY);
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-orientation={axis === 'x' ? 'vertical' : 'horizontal'}
      aria-label={t(axis === 'x' ? 'panel.resizeWidth' : 'panel.resizeHeight')}
      aria-valuenow={value}
      aria-valuemin={range.min}
      aria-valuemax={range.max}
      className={styles.resizer}
      data-ui="panel-resizer"
      data-state={axis}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        drag.current = { from: at(e), start: value };
      }}
      onPointerMove={(e) => {
        // The panel grows as its edge moves away from it: left, or up.
        if (drag.current) set(drag.current.start + drag.current.from - at(e));
      }}
      onPointerUp={() => {
        if (!drag.current) return;
        drag.current = null;
        rememberPanel();
      }}
      onKeyDown={(e) => {
        const to = {
          ArrowLeft: value + STEP,
          ArrowUp: value + STEP,
          ArrowRight: value - STEP,
          ArrowDown: value - STEP,
          Home: range.min,
          End: range.max,
        }[e.key];
        if (to === undefined) return;
        e.preventDefault();
        set(to);
        rememberPanel();
      }}
    />
  );
}

/** Right, bottom or floating, from the panel's header. */
export function PanelPlaceMenu(): React.JSX.Element {
  return (
    <MenuButton
      label={t('panel.position')}
      icon={<SquareHalfIcon />}
      onAction={(key) => {
        const position = PANEL_POSITIONS.find((p) => p === key);
        if (position) runCommand('view.setPanelPosition', { position });
      }}
    >
      {PANEL_POSITIONS.map((p) => (
        <MenuItem key={p} id={p}>
          {t(`panel.at.${p}`)}
        </MenuItem>
      ))}
    </MenuButton>
  );
}
