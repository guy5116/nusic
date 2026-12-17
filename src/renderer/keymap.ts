// The keymap at work in the UI (keybindings.md, ADR-322): one window listener runs the user's
// bindings, chords included. Focused controls and lists handle their own keys first; a key they
// leave alone bubbles here.
import { useMemo } from 'react';
import { commandById } from '../shared/commands';
import { hasKey, t } from '../shared/i18n';
import {
  actionId,
  CHORD_MS,
  isTyping,
  matchKeys,
  resolveKeymap,
  strokeOf,
  whenHolds,
  whenRequires,
  type Binding,
  type KeyContext,
} from '../shared/keymap';
import { listAt } from './lists';
import { goToTitle } from './nav';
import { useSetting, useSettings } from './stores/settings';

let keymap = resolveKeymap(useSettings.getState()['keys.bindings']);
useSettings.subscribe((s, prev) => {
  if (s['keys.bindings'] !== prev['keys.bindings']) keymap = resolveKeymap(s['keys.bindings']);
});

/** The effective keymap, for views that show it. */
export function useKeymap(): Binding[] {
  const user = useSetting('keys.bindings');
  return useMemo(() => resolveKeymap(user), [user]);
}

const TEXT_TYPES = new Set(['text', 'search', 'url', 'email', 'password', 'tel', 'number', '']);
const isTextField = (el: Element | null): boolean =>
  el instanceof HTMLTextAreaElement ||
  (el instanceof HTMLElement && el.isContentEditable) ||
  (el instanceof HTMLInputElement && TEXT_TYPES.has(el.type));

/** keybindings.md §1, read from the focused element (or `el`). */
export function keyContext(el: Element | null = document.activeElement): KeyContext {
  const list = listAt(el);
  return {
    textInput: isTextField(el),
    listFocus: list !== undefined,
    hasSelection: list?.hasSelection() ?? false,
    stage: document.querySelector('[data-ui="stage"]') !== null,
    vim: useSettings.getState()['keys.vim'],
    modalOpen: document.querySelector('[role="dialog"], [role="alertdialog"]') !== null,
    // The review queue is open: its keys win over S for shuffle (ADR-170).
    review: document.querySelector('[data-ui="review-view"]') !== null,
    doctor: document.querySelector('[data-ui="doctor-view"]') !== null,
    themeEditor: el?.closest('[data-ui="theme-editor"]') != null,
  };
}

/** Keys a focused list moves and selects with (ADR-322), and its type-ahead letters. */
const LIST_KEYS = new Set(
  [
    'up',
    'down',
    'left',
    'right',
    'pageup',
    'pagedown',
    'home',
    'end',
    'ctrl+home',
    'ctrl+end',
    'ctrl+shift+home',
    'ctrl+shift+end',
    'enter',
    'escape',
    'ctrl+a',
    'ctrl+space',
    'contextmenu',
    'shift+f10',
  ].flatMap((k) => (k.includes('ctrl') || k.includes('+') ? [k] : [k, `shift+${k}`])),
);
/** A focused control's own keys: buttons, links, check boxes and the like take Space and Enter. */
const CONTROL =
  'button, a[href], select, summary, input[type="checkbox"], input[type="radio"], [role="button"], ' +
  '[role="link"], [role="checkbox"], [role="switch"], [role="radio"], [role="menuitem"], ' +
  '[role="menuitemcheckbox"], [role="menuitemradio"], [role="tab"]';

let pending: string[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
const reset = (): void => {
  pending = [];
  clearTimeout(timer);
};

/**
 * Whether the keymap acts on this key, for a focused list deciding whether to handle it. A list
 * keeps its own keys and type-ahead letters unless a binding meant for lists (one whose `when`
 * needs `listFocus`) takes them; anything else the keymap binds goes to the keymap.
 */
export function keymapClaims(e: KeyboardEvent): boolean {
  const stroke = strokeOf(e);
  if (stroke === null) return false;
  const c = keyContext(e.target instanceof Element ? e.target : null);
  if (c.textInput && isTyping(stroke)) return false;
  if (pending.length > 0 && matchKeys(keymap, [...pending, stroke], c) !== 'none') return true;
  const own = LIST_KEYS.has(stroke) || /^(shift\+)?[\p{L}\p{N}]$/u.test(stroke);
  return keymap.some(
    (b) =>
      (b.key === stroke || b.key.startsWith(`${stroke} `)) &&
      whenHolds(b.when, c) &&
      (!own || whenRequires(b.when, 'listFocus')),
  );
}

function run(b: Binding): void {
  void window.nusic.commands.dispatch({ id: b.command, args: b.args ?? {}, origin: 'keybinding' });
}

function onKeyDown(e: KeyboardEvent): void {
  if (e.defaultPrevented || !e.isTrusted || e.isComposing) return;
  const stroke = strokeOf(e);
  if (stroke === null) return;
  const target = e.target instanceof Element ? e.target : null;
  if (
    (stroke === 'space' || stroke === 'enter') &&
    pending.length === 0 &&
    (target?.closest(CONTROL) || (stroke === 'enter' && target?.closest('input[type="range"]')))
  )
    return;
  const c = keyContext(target);
  if (c.textInput && isTyping(stroke)) {
    reset();
    return;
  }
  let m = matchKeys(keymap, [...pending, stroke], c);
  // A stroke that doesn't continue the chord starts over on its own.
  if (m === 'none' && pending.length > 0) {
    reset();
    m = matchKeys(keymap, [stroke], c);
  }
  if (m === 'none') return;
  e.preventDefault();
  e.stopPropagation();
  if (m === 'pending') {
    pending = [...pending, stroke];
    clearTimeout(timer);
    // On timeout, a binding of the strokes so far (`g` beside `g g`) runs; usually there is none.
    const sofar = pending;
    timer = setTimeout(() => {
      reset();
      const exact = keymap.findLast(
        (b) => b.key === sofar.join(' ') && whenHolds(b.when, keyContext()),
      );
      if (exact) run(exact);
    }, CHORD_MS);
    return;
  }
  reset();
  // A held F11 would flash the whole window at the key-repeat rate (security.md §8; ADR-441).
  if (e.repeat && m.command === 'view.toggleStage') return;
  run(m);
}

/** Installs the window listener; returns its removal. */
export function installKeymap(): () => void {
  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
    reset();
  };
}

// --- Showing keys -------------------------------------------------------------------------------

/** A key sequence as people read it: `Ctrl+Shift+Q`, `G G`, `↑`. */
export function formatKeys(keys: string): string {
  return keys
    .split(' ')
    .map((stroke) =>
      stroke
        .split(/\+(?=.)/)
        .map((part) => {
          const key = `keys.name.${part}`;
          return part.length > 1 && hasKey(key) ? t(key) : part.toUpperCase();
        })
        .join('+'),
    )
    .join(' ');
}

/** The first key bound to a command (with these args), shown beside it. */
export function shortcutOf(
  keymap: readonly Binding[],
  command: string,
  args?: Readonly<Record<string, unknown>>,
): string | undefined {
  const want = actionId(command, args);
  const b = keymap.find((x) => actionId(x.command, x.args) === want);
  return b && formatKeys(b.key);
}

/** A binding's command title, with its args when it has any ("Seek back 5 s"). */
export function bindingTitle(command: string, args?: Readonly<Record<string, unknown>>): string {
  const view = command === 'nav.go' ? goToTitle(args?.view) : undefined;
  if (view) return view;
  // A step down or up (seek, volume) reads as words: `keyArgs.<command>_less` and `_more`.
  const by = args?.by;
  const context = typeof by === 'number' ? (by < 0 ? 'less' : 'more') : '';
  if (typeof by === 'number' && hasKey(`keyArgs.${command}_${context}`))
    return t(`keyArgs.${command}`, {
      context,
      by: Math.abs(by),
      pct: Math.round(Math.abs(by) * 100),
    });
  const def = commandById.get(command);
  const title = def ? t(def.titleKey) : command;
  const extra = Object.entries(args ?? {})
    .map(([k, v]) => `${k}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
    .join(', ');
  return extra ? `${title} (${extra})` : title;
}
