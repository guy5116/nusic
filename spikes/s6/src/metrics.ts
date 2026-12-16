// In-page instrumentation driven by run.ts through window.__s6.

export const marks: Record<string, number> = { moduleStart: performance.now() };

/** Resolves after the next frame has been painted (rAF, then a task queued behind the frame). */
export function afterPaint(): Promise<number> {
  return new Promise((resolve) =>
    requestAnimationFrame(() => {
      const ch = new MessageChannel();
      ch.port1.onmessage = () => resolve(performance.now());
      ch.port2.postMessage(0);
    }),
  );
}

// Last trusted input and the time from it to the next painted frame. React handles discrete
// events synchronously, so that frame contains the update (sort, select, resize).
type InputKind = 'pointerdown' | 'pointerup' | 'keydown';
export const input: Record<InputKind, number> = { pointerdown: 0, pointerup: 0, keydown: 0 };
export const inputToPaint: Record<InputKind, number | null> = {
  pointerdown: null,
  pointerup: null,
  keydown: null,
};
for (const t of ['pointerdown', 'pointerup', 'keydown'] as const)
  addEventListener(
    t,
    (e) => {
      input[t] = e.timeStamp;
      inputToPaint[t] = null;
      void afterPaint().then((p) => (inputToPaint[t] = +(p - e.timeStamp).toFixed(1)));
    },
    { capture: true },
  );

export const cspViolations: string[] = [];
addEventListener('securitypolicyviolation', (e) =>
  cspViolations.push(`${e.violatedDirective} ${e.blockedURI}`),
);

export interface FrameStats {
  frames: number;
  durationMs: number;
  vsyncMs: number;
  interval: { p50: number; p95: number; p99: number; max: number };
  work: { p50: number; p95: number; p99: number; max: number };
  dropped: number; // intervals > 1.5 × vsync on this display
  over144: number; // frames whose main-thread work exceeded 6.94 ms (would miss at 144 Hz)
  over60: number; // frames whose main-thread work exceeded 16.7 ms (would miss at 60 Hz)
  unfilled: number; // frames where rendered rows did not cover the viewport
  longTasks: number;
  longTaskMaxMs: number;
  loafs: number; // long-animation-frame entries (> 50 ms)
}

const pct = (xs: number[], p: number): number => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return +(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] as number).toFixed(2);
};

export let vsyncMs = 1000 / 60;

/** Median rAF interval while idle; the display's frame period. */
export async function measureVsync(n = 120): Promise<number> {
  const ts: number[] = [];
  await new Promise<void>((done) => {
    const tick = (t: number): void => {
      ts.push(t);
      if (ts.length > n) done();
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  const d = ts.slice(1).map((t, i) => t - (ts[i] as number));
  vsyncMs = pct(d, 50);
  return vsyncMs;
}

export interface FillProbe {
  (): boolean;
}

/**
 * Runs `step` once per frame after the frame is painted (so the scroll event, React's
 * flushSync render and the paint of the next frame line up the way they do for a real scroll),
 * until it returns false. Records frame intervals, main-thread work per frame and viewport fill.
 */
export function recordFrames(
  step: ((frame: number) => boolean) | null,
  probe: FillProbe,
  stopAfterMs = 0,
): { done: Promise<FrameStats>; stop: () => void } {
  const ts: number[] = [];
  const work: number[] = [];
  let unfilled = 0;
  let stopped = false;
  const longs: number[] = [];
  let loafs = 0;
  const po = new PerformanceObserver((list) => {
    for (const e of list.getEntries()) {
      if (e.entryType === 'longtask') longs.push(e.duration);
      else loafs++;
    }
  });
  po.observe({ entryTypes: ['longtask', 'long-animation-frame'] });
  const t0 = performance.now();
  let resolveDone!: (s: FrameStats) => void;
  const done = new Promise<FrameStats>((r) => (resolveDone = r));
  const ch = new MessageChannel();
  let frameTs = 0;
  ch.port1.onmessage = () => {
    work.push(performance.now() - frameTs);
    const more =
      !stopped &&
      (step ? step(ts.length) : true) &&
      (stopAfterMs === 0 || performance.now() - t0 < stopAfterMs);
    if (more) requestAnimationFrame(tick);
    else finish();
  };
  const tick = (t: number): void => {
    frameTs = t;
    ts.push(t);
    if (!probe()) unfilled++;
    ch.port2.postMessage(0);
  };
  const finish = (): void => {
    po.disconnect();
    ch.port1.close();
    const iv = ts.slice(1).map((t, i) => t - (ts[i] as number));
    resolveDone({
      frames: ts.length,
      durationMs: +(performance.now() - t0).toFixed(1),
      vsyncMs: +vsyncMs.toFixed(3),
      interval: { p50: pct(iv, 50), p95: pct(iv, 95), p99: pct(iv, 99), max: pct(iv, 100) },
      work: { p50: pct(work, 50), p95: pct(work, 95), p99: pct(work, 99), max: pct(work, 100) },
      dropped: iv.filter((d) => d > vsyncMs * 1.5).length,
      over144: work.filter((w) => w > 1000 / 144).length,
      over60: work.filter((w) => w > 1000 / 60).length,
      unfilled,
      longTasks: longs.length,
      longTaskMaxMs: +Math.max(0, ...longs).toFixed(1),
      loafs,
    });
  };
  requestAnimationFrame(tick);
  return { done, stop: () => (stopped = true) };
}

// ---- window.__s6: the surface run.ts drives ----

export interface S6 {
  marks: typeof marks;
  input: typeof input;
  inputToPaint: typeof inputToPaint;
  cspViolations: string[];
  drag?: { keys: number; getItemsMs: number; startedAt: number };
  lastDrop?: Record<string, unknown>;
  lastAction?: unknown;
  resizeEnd?: Record<string, unknown>;
  app?: {
    selectedCount: () => number;
    selection: () => unknown;
    setColumns: (ids: ('title' | 'artist' | 'album' | 'duration' | 'year')[]) => void;
    widths: () => Record<string, unknown>;
    table: () => HTMLElement | null;
    sort: () => unknown;
  };
  [k: string]: unknown;
}

export const metrics: S6 = { marks, input, inputToPaint, cspViolations };
(window as unknown as { __s6: S6 }).__s6 = metrics;

const ROW = 32; // keep in sync with ROW_H in main.tsx

function table(): HTMLElement {
  const el = metrics.app?.table();
  if (!el) throw new Error('table not mounted');
  return el;
}

function fillProbe(el: HTMLElement, rowCount: number): FillProbe {
  return () => {
    const top = el.scrollTop;
    const first = Math.max(1, Math.floor((top + ROW) / ROW));
    const last = Math.min(rowCount, Math.floor((top + el.clientHeight - 1) / ROW));
    const seen = new Set<number>();
    for (const r of el.querySelectorAll('[role=row][aria-rowindex]'))
      seen.add(Number(r.getAttribute('aria-rowindex')) - 1);
    for (let i = first; i <= last; i++) if (!seen.has(i)) return false;
    return true;
  };
}

function rng(seed: number): () => number {
  let a = seed;
  return () => (a = (a * 1103515245 + 12345) % 2147483648) / 2147483648;
}

Object.assign(metrics, {
  afterPaint,
  measureVsync,
  domStats: () => {
    const el = table();
    const rows = el.querySelectorAll('[role=row]');
    return {
      rowsInDom: rows.length,
      cellsInDom: el.querySelectorAll('[role=gridcell],[role=rowheader]').length,
      nodesInTable: el.getElementsByTagName('*').length,
      nodesInDocument: document.getElementsByTagName('*').length,
      heapUsedMB: +(
        (performance as unknown as { memory: { usedJSHeapSize: number } }).memory.usedJSHeapSize /
        2 ** 20
      ).toFixed(1),
    };
  },
  /** Idle baseline: no scrolling. */
  idle: (ms: number) => {
    const el = table();
    return recordFrames(null, fillProbe(el, Number(el.getAttribute('aria-rowcount')) - 1), ms).done;
  },
  /** Constant-speed sweep from the top to the bottom. */
  sweep: (stepPx: number, maxFrames = Infinity) => {
    const el = table();
    el.scrollTop = 0;
    const max = el.scrollHeight - el.clientHeight;
    return recordFrames(
      (f) => {
        if (el.scrollTop >= max || f >= maxFrames) return false;
        el.scrollTop += stepPx;
        return true;
      },
      fillProbe(el, Number(el.getAttribute('aria-rowcount')) - 1),
    ).done;
  },
  /** Kinetic fling: initial velocity v0 px/s decaying with time constant tau ms, like a touchpad fling. */
  fling: (startPx: number, v0: number, tauMs = 325) => {
    const el = table();
    el.scrollTop = startPx;
    let v = v0;
    let last = performance.now();
    let pos = startPx;
    return recordFrames(
      () => {
        const now = performance.now();
        const dt = now - last;
        last = now;
        pos += (v * dt) / 1000;
        v *= Math.exp(-dt / tauMs);
        el.scrollTop = pos;
        return Math.abs(v) > 50;
      },
      fillProbe(el, Number(el.getAttribute('aria-rowcount')) - 1),
    ).done;
  },
  /** Scrollbar-thumb jumps to random positions, one per frame. */
  jumps: (n: number) => {
    const el = table();
    const r = rng(42);
    const max = el.scrollHeight - el.clientHeight;
    return recordFrames(
      (f) => {
        el.scrollTop = Math.floor(r() * max);
        return f < n;
      },
      fillProbe(el, Number(el.getAttribute('aria-rowcount')) - 1),
    ).done;
  },
  /** Passive recording while run.ts sends real wheel / mouse input. */
  startRecording: () => {
    const el = table();
    const rec = recordFrames(null, fillProbe(el, Number(el.getAttribute('aria-rowcount')) - 1));
    metrics.stopRecording = () => {
      rec.stop();
      return rec.done;
    };
  },
  /** Scroll so body row `index` (1-based) sits at the top of the viewport. */
  scrollToRow: async (index: number) => {
    const el = table();
    el.scrollTop = (index - 1) * ROW;
    await afterPaint();
    await afterPaint();
  },
  announcer: () =>
    [...document.querySelectorAll('[data-live-announcer] [aria-live]')].map((n) => ({
      live: n.getAttribute('aria-live'),
      text: n.textContent,
    })),
});
