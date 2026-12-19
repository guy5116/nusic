// The Milkdrop frame (phase-7 §7.2, ADR-477): butterchurn in a `nusic-viz://` iframe, under its own
// CSP (the only page with 'unsafe-eval', for the presets' equations), with no preload and no IPC.
// The UI posts each channel's latest samples once per frame it wants drawn, with the preset to
// show; nothing else comes in. Without those messages it draws nothing. Every frame goes through
// the luminance limiter before it reaches the screen (ADR-478).
import butterchurn, { type Visualizer } from 'butterchurn';
import { VIZ_BINS } from '../shared/engine-protocol';
import { ToVizSchema, type FromViz, type ToViz, type VizFrameDebug } from '../shared/viz-frame';
import { lumaRecorder } from '../renderer/viz/luma';
import { signalFrame } from '../renderer/viz/signal';
import { createLimiter, type Limiter } from './limiter';
import { PRESETS, presetAt } from './presets';
import './viz.css';

/** Seconds one preset blends into the next. */
const BLEND_S = 2.5;
/** Butterchurn draws at most this many pixels; the limiter scales its image to the canvas. */
const MAX_PIXELS = 1920 * 1080;

// frame-ancestors (main's CSP header) makes this the UI's origin.
const parentOrigin = location.ancestorOrigins[0] ?? '';
const say = (m: FromViz): void => {
  if (parentOrigin) parent.postMessage(m, parentOrigin);
};

const out = document.createElement('canvas');
document.body.append(out);
const source = document.createElement('canvas');
const mono = new Uint8Array(VIZ_BINS);
let viz: Visualizer | null = null;
let limiter: Limiter | null = null;
let levels: ToViz | null = null;
let raf = 0;
let last = 0;
let frames = 0;
let shown = -1;
/** Seconds drawn since the preset setting last changed, for auto-cycle. */
let held = 0;
/** The test hook is stepping its own frames, so the UI's are ignored. */
let stepping = false;

function fail(): void {
  if (!viz) return;
  viz = null;
  limiter = null;
  cancelAnimationFrame(raf);
  say({ type: 'failed' });
}

function size(): void {
  const w = Math.max(1, Math.round(out.clientWidth * devicePixelRatio));
  const h = Math.max(1, Math.round(out.clientHeight * devicePixelRatio));
  const scale = Math.min(1, Math.sqrt(MAX_PIXELS / (w * h)));
  out.width = w;
  out.height = h;
  source.width = Math.max(1, Math.round(w * scale));
  source.height = Math.max(1, Math.round(h * scale));
  viz?.setRendererSize(source.width, source.height);
}

/** Draws `input`, `dt` seconds after the last frame, through the limiter. False if it can't. */
function render(input: ToViz, dt: number): boolean {
  if (!viz || !limiter) return false;
  held += dt;
  const want = presetAt(input.preset, input.cycle ? Math.floor(held / input.cycle) : 0);
  const preset = PRESETS[want];
  if (want !== shown && preset) {
    shown = want;
    try {
      viz.loadPreset(preset[1], frames ? BLEND_S : 0);
    } catch {
      // A preset that won't compile leaves the last one showing.
    }
  }
  for (let i = 0; i < VIZ_BINS; i++)
    mono[i] = ((input.timeL[i] ?? 128) + (input.timeR[i] ?? 128)) >> 1;
  try {
    viz.render({
      audioLevels: {
        timeByteArray: mono,
        timeByteArrayL: input.timeL,
        timeByteArrayR: input.timeR,
      },
      elapsedTime: dt,
    });
    // At most a 30 fps step (limiter.test.ts covers 30 fps and up), so a gap can't make a jump.
    limiter.draw(source, Math.min(1 / 30, dt));
  } catch {
    fail();
    return false;
  }
  frames += 1;
  return true;
}

function draw(now: number): void {
  raf = 0;
  if (!levels || stepping) return;
  // Seconds since the last frame; a gap (paused, hidden) counts as a tenth.
  const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 60;
  last = now;
  render(levels, dt);
}

addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== parent || e.origin !== parentOrigin || !viz) return;
  const m = ToVizSchema.safeParse(e.data);
  if (!m.success) return;
  if (m.data.preset !== levels?.preset || m.data.cycle !== levels.cycle) held = 0;
  levels = m.data;
  if (!raf) raf = requestAnimationFrame(draw);
});

try {
  size();
  limiter = createLimiter(out);
  viz = butterchurn.default.createVisualizer(null, source, {
    width: source.width,
    height: source.height,
    pixelRatio: 1,
    textureRatio: 1,
  });
  for (const c of [out, source]) c.addEventListener('webglcontextlost', fail);
  new ResizeObserver(size).observe(out);
  say({ type: 'ready' });
} catch {
  say({ type: 'failed' });
}

if (__NUSIC_FLAVOR__ !== 'release') {
  const debug: VizFrameDebug = {
    frames: () => frames,
    async step(signal, hz, steps, dt) {
      const rec = lumaRecorder('black');
      stepping = true;
      try {
        for (let i = 0; i < steps; i++) {
          const t = i * dt * 1000;
          const { timeL, timeR } = signalFrame(signal, hz, t);
          const input: ToViz = {
            type: 'levels',
            timeL,
            timeR,
            preset: levels?.preset ?? 1,
            cycle: levels?.cycle ?? 0,
          };
          if (!render(input, dt)) throw new Error('the frame is not drawing');
          rec.sample(out, t);
          // A task a step, so the frame's process stays responsive.
          await new Promise((r) => setTimeout(r));
        }
      } finally {
        stepping = false;
      }
      return rec.recording;
    },
  };
  Object.assign(window, { nusicVizFrameDebug: debug });
}
