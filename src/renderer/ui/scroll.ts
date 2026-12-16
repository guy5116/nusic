// Views scroll in the content sheet (`<main data-ui="content">`), Up Next in the right panel;
// virtualized lists inside window against that element, offset by where they start (ADR-060).
// The element travels as state, not a ref, so lists mounted with it see it on their first effects.
import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react';

export const ScrollContext = createContext<HTMLElement | null>(null);

export const useScrollElement = (): HTMLElement | null => useContext(ScrollContext);

/**
 * How far `el` starts below the top of the scroll content (a virtualizer's `scrollMargin`).
 * Measured whenever the content resizes, which is when content above it can have moved.
 */
export function useScrollMargin(el: RefObject<HTMLElement | null>): number {
  const scroll = useScrollElement();
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const e = el.current;
    if (!scroll || !e) return;
    const ro = new ResizeObserver(() => {
      const m =
        e.getBoundingClientRect().top - scroll.getBoundingClientRect().top + scroll.scrollTop;
      setMargin((prev) => (Math.abs(prev - m) > 0.5 ? m : prev));
    });
    if (scroll.firstElementChild) ro.observe(scroll.firstElementChild);
    ro.observe(e);
    return () => {
      ro.disconnect();
    };
  }, [scroll, el]);
  return margin;
}
