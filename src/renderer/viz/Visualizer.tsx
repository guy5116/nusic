// A visualizer (phase-7 §7.2): behind Stage view, or small in the now-playing bar. It draws on
// the display's frames up to `visualizer.maxFps`, only while it can be seen: not while the window
// is hidden, the canvas is off screen or (in the bar) Stage covers it. Then it stops, and so do
// the engine's frames once no visualizer draws. Reduced motion turns it off (security.md §8).
// Milkdrop draws in its own frame (milkdrop.ts); where it can't, Canvas2D bars stand in.
import { useEffect, useRef, useState } from 'react';
import { VIZ_ORIGIN } from '../../shared/constants';
import { parseColor, toSrgb, type Rgb } from '../../shared/theme/color';
import type { VisualizerKind } from '../../shared/layout';
import { useSetting, useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { motion } from '../theme/engine';
import { pace } from './analysis';
import { subscribe } from './feed';
import { milkdrop } from './milkdrop';
import { createRenderer, type Colors, type Renderer } from './renderers';
import styles from './Visualizer.module.css';

export type VisualizerPlace = 'stage' | 'bar';

/** Tests watch each place's frames (non-release builds; debug.ts). */
export const drawn: Record<
  VisualizerPlace,
  { frames: number; hook: ((c: HTMLCanvasElement) => void) | null }
> = {
  stage: { frames: 0, hook: null },
  bar: { frames: 0, hook: null },
};

/** Whether motion is full (the theme engine's `motion()`), kept current as either source changes. */
export function useFullMotion(): boolean {
  useSetting('appearance.motion');
  const [, changed] = useState(0);
  useEffect(() => {
    const m = matchMedia('(prefers-reduced-motion: reduce)');
    const bump = (): void => {
      changed((n) => n + 1);
    };
    m.addEventListener('change', bump);
    return () => {
      m.removeEventListener('change', bump);
    };
  }, []);
  return motion() === 'full';
}

export function Visualizer({
  place,
  className,
}: {
  place: VisualizerPlace;
  className?: string | undefined;
}): React.JSX.Element | null {
  const kind = useSetting(place === 'stage' ? 'visualizer.stage' : 'visualizer.bar');
  const covered = useUi((s) => place === 'bar' && s.stage);
  const full = useFullMotion();
  // A WebGL2 canvas that failed or lost its context gives way to a fresh Canvas2D one.
  const [noGl, setNoGl] = useState(false);
  if (kind === 'none' || !full) return null;
  const shown = kind === 'milkdrop' && noGl ? 'bars' : kind;
  return (
    <Canvas
      key={`${shown}${noGl ? '-2d' : ''}`}
      kind={shown}
      place={place}
      covered={covered}
      gl={!noGl}
      className={className}
      onGlFailed={setNoGl}
    />
  );
}

/** The theme's `--viz-*` colors as sRGB, read off the canvas (dynamic color changes them). */
function readColors(el: Element): Colors {
  const style = getComputedStyle(el);
  const get = (name: string): string | undefined =>
    style.getPropertyValue(name).trim() || undefined;
  const rgb = (name: string, fallback: Rgb): Rgb => {
    const c = parseColor(get(name) ?? '', get);
    return c ? toSrgb(c) : fallback;
  };
  return {
    low: rgb('--viz-low', [1, 0.7, 0.3]),
    high: rgb('--viz-high', [1, 1, 1]),
    peak: rgb('--viz-peak', [1, 1, 1]),
  };
}

function Canvas({
  kind,
  place,
  covered,
  gl,
  className,
  onGlFailed,
}: {
  kind: VisualizerKind;
  place: VisualizerPlace;
  covered: boolean;
  gl: boolean;
  className: string | undefined;
  onGlFailed: (failed: true) => void;
}): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [backend, setBackend] = useState<Renderer['backend'] | null>(null);
  // Stage covering the bar's visualizer stops it like being off screen does.
  const coveredRef = useRef(covered);
  const sync = useRef<() => void>(() => undefined);
  useEffect(() => {
    coveredRef.current = covered;
    sync.current();
  }, [covered]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const iframe = frameRef.current;
    const el = canvas ?? iframe;
    if (!el) return;
    const lost = (): void => {
      onGlFailed(true);
    };
    let renderer: Renderer;
    try {
      if (iframe)
        renderer = milkdrop(iframe, {
          ready: () => {
            setBackend('webgl2');
          },
          failed: lost,
        });
      else if (canvas && kind !== 'milkdrop') {
        renderer = createRenderer(canvas, kind, gl);
        setBackend(renderer.backend);
      } else return;
    } catch {
      lost();
      return;
    }
    el.addEventListener('webglcontextlost', lost);

    let colors = readColors(el);
    let colorsAt = 0;
    let raf = 0;
    let last = 0;
    let due = 0;
    let unsubscribe: (() => void) | null = null;
    let onScreen = true;

    const frame = (now: number): void => {
      raf = 0;
      const next = pace(due, now, 1000 / useSettings.getState()['visualizer.maxFps']);
      if (next === null) {
        raf = requestAnimationFrame(frame);
        return;
      }
      due = next;
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
      last = now;
      if (now - colorsAt > 500) {
        colors = readColors(el);
        colorsAt = now;
      }
      const more = renderer.draw(now, dt, colors);
      drawn[place].frames += 1;
      if (canvas) drawn[place].hook?.(canvas);
      // Moving between engine frames: the next display frame. Otherwise the next engine frame
      // wakes it.
      if (more) raf = requestAnimationFrame(frame);
      else last = 0;
    };
    const wake = (): void => {
      if (unsubscribe && raf === 0) raf = requestAnimationFrame(frame);
    };
    const start = (): void => {
      if (unsubscribe) return;
      unsubscribe = subscribe(wake);
      last = 0;
      wake();
    };
    const stop = (): void => {
      cancelAnimationFrame(raf);
      raf = 0;
      unsubscribe?.();
      unsubscribe = null;
    };
    sync.current = () => {
      if (document.hidden || !onScreen || coveredRef.current) stop();
      else start();
    };
    const visibility = (): void => {
      sync.current();
    };
    document.addEventListener('visibilitychange', visibility);
    const seen = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      sync.current();
    });
    seen.observe(el);
    const sized = new ResizeObserver(() => {
      const dpr = devicePixelRatio;
      const w = Math.max(1, Math.round(el.clientWidth * dpr));
      const h = Math.max(1, Math.round(el.clientHeight * dpr));
      if (canvas && (canvas.width !== w || canvas.height !== h)) {
        canvas.width = w;
        canvas.height = h;
      }
      renderer.resize(w, h, dpr);
      wake();
    });
    sized.observe(el);
    sync.current();
    return () => {
      stop();
      sync.current = () => undefined;
      seen.disconnect();
      sized.disconnect();
      document.removeEventListener('visibilitychange', visibility);
      el.removeEventListener('webglcontextlost', lost);
      renderer.dispose();
    };
  }, [kind, gl, place, onGlFailed]);

  const attrs = {
    className: `${styles.canvas ?? ''} ${className ?? ''}`,
    'data-kind': kind,
    'data-state': backend ?? undefined,
    'aria-hidden': true,
  };
  // The frame is another origin (nusic-viz://), sandboxed, and can't take focus or the pointer.
  return kind === 'milkdrop' ? (
    <iframe
      ref={frameRef}
      src={`${VIZ_ORIGIN}/`}
      sandbox="allow-scripts allow-same-origin"
      referrerPolicy="no-referrer"
      tabIndex={-1}
      data-ui="visualizer"
      {...attrs}
    />
  ) : (
    <canvas ref={canvasRef} data-ui="visualizer" {...attrs} />
  );
}
