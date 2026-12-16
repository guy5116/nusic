// One context menu for the whole UI (phase-1 §1.3): views open it at the pointer, or at the
// focused item for Shift+F10 and the Menu key. Focus returns to where it was when it closes.
// An entry may open a submenu (Add to playlist).
import { useRef } from 'react';
import { Menu, MenuItem, Popover, Separator, SubmenuTrigger } from 'react-aria-components';
import { create } from 'zustand';
import styles from './controls.module.css';

export interface MenuAction {
  id: string;
  label: string;
  run: () => void;
  disabled?: boolean;
}
export interface Submenu {
  id: string;
  label: string;
  entries: MenuEntry[];
}
export type MenuEntry = MenuAction | Submenu | 'separator';

interface MenuState {
  x: number;
  y: number;
  label: string;
  entries: MenuEntry[];
  returnFocus: HTMLElement | null;
}

const useMenu = create<{ menu: MenuState | null }>()(() => ({ menu: null }));

export function openContextMenu(at: { x: number; y: number }, label: string, entries: MenuEntry[]) {
  const active = document.activeElement;
  useMenu.setState({
    menu: {
      ...at,
      label,
      entries,
      returnFocus: active instanceof HTMLElement ? active : null,
    },
  });
}

/** A point just inside an element, for menus opened from the keyboard. */
export function pointIn(el: Element): { x: number; y: number } {
  const r = el.getBoundingClientRect();
  return { x: r.left + Math.min(32, r.width / 2), y: r.top + Math.min(r.height, 32) };
}

const cls = (name: string): string => styles[name] ?? '';

function items(entries: readonly MenuEntry[], choose: (a: MenuAction) => void): React.ReactNode[] {
  return entries.map((e, i) =>
    e === 'separator' ? (
      <Separator key={`sep-${String(i)}`} className={cls('menuSeparator')} />
    ) : 'entries' in e ? (
      <SubmenuTrigger key={e.id}>
        <MenuItem id={e.id} className={`${cls('menuItem')} ${cls('submenuItem')}`}>
          {e.label}
        </MenuItem>
        <Popover className={`${cls('popover')} ${cls('submenu')}`} offset={-4}>
          <Menu aria-label={e.label} className={cls('menu')}>
            {items(e.entries, choose)}
          </Menu>
        </Popover>
      </SubmenuTrigger>
    ) : (
      <MenuItem
        key={e.id}
        id={e.id}
        isDisabled={e.disabled ?? false}
        className={cls('menuItem')}
        onAction={() => {
          choose(e);
        }}
      >
        {e.label}
      </MenuItem>
    ),
  );
}

export function ContextMenuHost(): React.JSX.Element {
  const menu = useMenu((s) => s.menu);
  const anchor = useRef<HTMLDivElement>(null);
  const close = (): void => {
    const focus = menu?.returnFocus;
    useMenu.setState({ menu: null });
    if (focus?.isConnected) focus.focus({ preventScroll: true });
  };
  return (
    <>
      <div
        ref={anchor}
        className={cls('menuAnchor')}
        style={menu ? { left: menu.x, top: menu.y } : undefined}
      />
      <Popover
        triggerRef={anchor}
        isOpen={menu !== null}
        onOpenChange={(open) => {
          if (!open) close();
        }}
        placement="bottom start"
        offset={2}
        className={cls('popover')}
        data-ui="context-menu"
      >
        <Menu aria-label={menu?.label ?? ''} autoFocus="first" className={cls('menu')}>
          {items(menu?.entries ?? [], (a) => {
            close();
            a.run();
          })}
        </Menu>
      </Popover>
    </>
  );
}
