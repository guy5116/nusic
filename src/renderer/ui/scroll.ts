// Views scroll in the content sheet (`<main data-ui="content">`); virtualized lists inside a view
// window against it, offset by where they start (ADR-060).
import { createContext, useContext, useLayoutEffect, useState, type RefObject } from 'react';

export const ScrollContext = createContext<RefObject<HTMLElement | null>>({ current: null });

export const useScrollElement = (): RefObject<HTMLElement | null> => useContext(ScrollContext);

/**
 * How far `el` starts below the top of the scroll content (a virtualizer's `scrollMargin`).
 * Measured whenever the view resizes, which is when content above it can have moved.
 */
export function useScrollMargin(el: RefObject<HTMLElement | null>): number {
  const scroll = useScrollElement();
  const [margin, setMargin] = useState(0);
  useLayoutEffect(() => {
    const s = scroll.current;
    const e = el.current;
    if (!s || !e) return;
    const ro = new ResizeObserver(() => {
      const m = e.getBoundingClientRect().top - s.getBoundingClientRect().top + s.scrollTop;
      setMargin((prev) => (Math.abs(prev - m) > 0.5 ? m : prev));
    });
    if (s.firstElementChild) ro.observe(s.firstElementChild);
    ro.observe(e);
    return () => {
      ro.disconnect();
    };
  }, [scroll, el]);
  return margin;
}
