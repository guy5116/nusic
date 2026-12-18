// The motion pass (phase-7 §7.5, ADR-500): one deliberate motion per interaction, transform and
// opacity only, every duration and easing a theme token. Nothing here moves unless motion is
// full (ADR-426): reduced motion and none get the change at once.
import { flushSync } from 'react-dom';
import { motion } from '../theme/engine';

/** A token's value as the theme sets it now (`--ease-out`). */
const token = (name: string): string =>
  getComputedStyle(document.documentElement).getPropertyValue(name).trim();

/** A duration token in milliseconds (`--dur-med`: `220ms`, or `0.22s`). */
export function tokenMs(name: string): number {
  const v = token(name);
  const n = parseFloat(v);
  if (!Number.isFinite(n)) return 0;
  return v.endsWith('ms') ? n : n * 1000;
}

const full = (): boolean => motion() === 'full';

const SLIDE = 'slide';

/**
 * Slides `el` in from `dy` px above (negative) or below where it now stands, over `--dur-med`: a
 * row a move put somewhere else. Added to the row's own transform, so a virtualized row keeps its
 * place; a slide already running on it gives way.
 */
export function slide(el: HTMLElement, dy: number): void {
  if (!full()) return;
  for (const a of el.getAnimations()) if (a.id === SLIDE) a.cancel();
  const a = el.animate([{ transform: `translateY(${String(dy)}px)` }, { transform: 'none' }], {
    duration: tokenMs('--dur-med'),
    easing: token('--ease-out') || 'ease-out',
    composite: 'add',
  });
  a.id = SLIDE;
}

/** The view-transition-name of the element that morphs (global.css styles its group). */
export const MORPH = 'morph';
/** How long a morph waits for the new view to show its end of it before going without. */
const MORPH_WAIT_MS = 300;

/** Resolves with `find()`'s element once the document has it (decoded, for an image), or null. */
function appearing(find: () => HTMLElement | null): Promise<HTMLElement | null> {
  return new Promise<HTMLElement | null>((resolve) => {
    const done = (el: HTMLElement | null): void => {
      watch.disconnect();
      clearTimeout(timer);
      resolve(el);
    };
    const check = (): void => {
      const el = find();
      if (el) done(el);
    };
    const watch = new MutationObserver(check);
    watch.observe(document.body, { childList: true, subtree: true });
    const timer = setTimeout(() => {
      done(null);
    }, MORPH_WAIT_MS);
    check();
  }).then((el) =>
    el instanceof HTMLImageElement
      ? el.decode().then(
          () => el,
          () => el,
        )
      : el,
  );
}

/**
 * Runs `update` (a route change) as a view transition in which `from` grows into the element
 * `to` finds once the new view shows it: the album grid's cover into the album page's. The old
 * view fades into the new meanwhile. The new view has a moment to load its data; past that the
 * morph goes without its end, and the cover fades with the rest.
 */
export function morph(
  from: HTMLElement | null | undefined,
  update: () => void,
  to: () => HTMLElement | null,
): void {
  if (!from || !full() || document.hidden) {
    update();
    return;
  }
  from.style.viewTransitionName = MORPH;
  const vt = document.startViewTransition(async () => {
    from.style.viewTransitionName = '';
    flushSync(update);
    const end = await appearing(to);
    if (!end) return;
    end.style.viewTransitionName = MORPH;
    void vt.finished.finally(() => {
      end.style.viewTransitionName = '';
    });
  });
  // A transition the browser skips (a hidden window) still runs the update.
  vt.ready.catch(() => undefined);
}
