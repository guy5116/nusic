// The built-in visualizers (phase-7 §7.2, ADR-470). Each draws what analysis.ts makes of the
// engine's frames onto one canvas. The spectrogram has a WebGL2 renderer (its history is a
// texture, so a frame is one draw call and the scroll moves smoothly between rows); every
// visualizer has a Canvas2D one, which the spectrogram falls back to without WebGL2.
// Colors are the theme's `--viz-*` tokens, read by the caller.
import type { Rgb } from '../../shared/theme/color';
import { VIZ_BINS } from '../../shared/engine-protocol';
import type { VisualizerKind } from '../../shared/layout';
import { Analysis, Column, waveform } from './analysis';
import { latest, spectrumAt } from './feed';

export interface Colors {
  low: Rgb;
  high: Rgb;
  peak: Rgb;
}

export interface Renderer {
  readonly backend: 'webgl2' | 'canvas2d';
  /** The canvas's size in device pixels, and device pixels per CSS pixel. */
  resize(width: number, height: number, dpr: number): void;
  /**
   * Draws at `now` (ms), `dt` seconds after the last. True while it moves between engine frames
   * (it wants the next display frame); false when only a new engine frame can change it.
   */
  draw(now: number, dt: number, colors: Colors): boolean;
  dispose(): void;
}

/**
 * A WebGL2 renderer for `kind` where there is one, `gl` allows it and the canvas can have it;
 * else Canvas2D. Throws when WebGL2 came but couldn't be set up: the caller retries on a fresh
 * canvas without it.
 */
export function createRenderer(
  canvas: HTMLCanvasElement,
  kind: Exclude<VisualizerKind, 'milkdrop'>,
  gl: boolean,
): Renderer {
  if (gl && kind === 'spectrogram') {
    const context = canvas.getContext('webgl2', { antialias: false, premultipliedAlpha: true });
    if (context) return spectrogramGl(context);
  }
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('no 2d context');
  switch (kind) {
    case 'bars':
    case 'mirrored':
    case 'radial':
      return bars(ctx, kind);
    case 'oscilloscope':
    case 'lissajous':
      return scope(ctx, kind);
    case 'spectrogram':
      return spectrogram2d(ctx);
    case 'particles':
      return particles(ctx);
  }
}

const css = ([r, g, b]: Rgb, a = 1): string =>
  `rgb(${String(Math.round(r * 255))} ${String(Math.round(g * 255))} ${String(Math.round(b * 255))} / ${String(a)})`;
const mix = (a: Rgb, b: Rgb, k: number): Rgb => [
  a[0] + (b[0] - a[0]) * k,
  a[1] + (b[1] - a[1]) * k,
  a[2] + (b[2] - a[2]) * k,
];
const rateNow = (): number => latest()?.frame.rate ?? 48_000;

/** Spectrum bars from the bottom; mirrored (lows in the middle, up and down); or around a ring. */
function bars(ctx: CanvasRenderingContext2D, mode: 'bars' | 'mirrored' | 'radial'): Renderer {
  let w = 1;
  let h = 1;
  let dpr = 1;
  let a = new Analysis(16);
  const spectrum = new Float32Array(VIZ_BINS);
  return {
    backend: 'canvas2d',
    resize(width, height, ratio) {
      w = width;
      h = height;
      dpr = ratio;
      const cssW = w / dpr;
      const cssMin = Math.min(w, h) / dpr;
      const n =
        mode === 'bars'
          ? Math.round(cssW / 10)
          : mode === 'mirrored'
            ? Math.round(cssW / 20)
            : Math.round(cssMin / 8);
      const count = Math.min(96, Math.max(8, n));
      if (count !== a.count) a = new Analysis(count);
    },
    draw(now, dt, colors) {
      a.update(spectrumAt(now, spectrum), rateNow(), dt);
      ctx.clearRect(0, 0, w, h);
      const n = a.count;
      const cap = Math.max(1, Math.round(2 * dpr));
      if (mode === 'radial') {
        const cx = w / 2;
        const cy = h / 2;
        const r0 = Math.min(w, h) * 0.2;
        const len = Math.min(w, h) * 0.24;
        const fill = ctx.createRadialGradient(cx, cy, r0, cx, cy, r0 + len);
        fill.addColorStop(0, css(colors.low));
        fill.addColorStop(1, css(colors.high));
        ctx.lineWidth = ((Math.PI * r0) / n) * 0.62;
        const ray = (i: number, from: number, to: number): void => {
          // The right half from the top, clockwise, and its mirror on the left.
          const t = ((i + 0.5) / n) * Math.PI;
          for (const s of [1, -1]) {
            const x = Math.sin(t) * s;
            const y = -Math.cos(t);
            ctx.moveTo(cx + x * from, cy + y * from);
            ctx.lineTo(cx + x * to, cy + y * to);
          }
        };
        ctx.beginPath();
        for (let i = 0; i < n; i++) ray(i, r0, r0 + (a.bars[i] ?? 0) * len + cap);
        ctx.strokeStyle = fill;
        ctx.stroke();
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const p = r0 + (a.peaks[i] ?? 0) * len + 2 * cap;
          ray(i, p, p + cap);
        }
        ctx.strokeStyle = css(colors.peak, 0.9);
        ctx.stroke();
        return !a.settled;
      }
      const mirrored = mode === 'mirrored';
      const slot = mirrored ? w / (2 * n) : w / n;
      const bw = Math.max(1, slot * 0.7);
      const base = mirrored ? h / 2 : h;
      const tall = mirrored ? h * 0.44 : h * 0.9;
      const fill = ctx.createLinearGradient(0, mirrored ? 0 : h, 0, mirrored ? h : 0);
      if (mirrored) {
        fill.addColorStop(0, css(colors.high));
        fill.addColorStop(0.5, css(colors.low));
        fill.addColorStop(1, css(colors.high));
      } else {
        fill.addColorStop(0, css(colors.low));
        fill.addColorStop(1, css(colors.high));
      }
      // Lows at the left, or in the middle going out both ways.
      const xs = (i: number): number[] =>
        mirrored
          ? [w / 2 + i * slot + (slot - bw) / 2, w / 2 - (i + 1) * slot + (slot - bw) / 2]
          : [i * slot + (slot - bw) / 2];
      ctx.fillStyle = fill;
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const bh = Math.max(cap, (a.bars[i] ?? 0) * tall);
        for (const x of xs(i)) ctx.rect(x, base - bh, bw, mirrored ? 2 * bh : bh);
      }
      ctx.fill();
      ctx.fillStyle = css(colors.peak, 0.9);
      ctx.beginPath();
      for (let i = 0; i < n; i++) {
        const y = base - (a.peaks[i] ?? 0) * tall - 2 * cap;
        for (const x of xs(i)) {
          ctx.rect(x, y - cap, bw, cap);
          if (mirrored) ctx.rect(x, 2 * base - y, bw, cap);
        }
      }
      ctx.fill();
      return !a.settled;
    },
    dispose() {
      // nothing held beyond the canvas
    },
  };
}

/**
 * Traces fade over TRACE_S, like a phosphor screen, and each is drawn at a share of a fixed light
 * (GAIN) that shrinks with its age. A busy trace (noise) is longer than a calm one, so it is
 * drawn fainter: no trace puts more ink on the screen than INK lengths of the canvas. Together
 * they bound how much any part of the screen can brighten or darken, however the music
 * changes (ADR-472).
 */
const TRACE_S = 0.14;
const GAIN = 3;
const INK = 3;
/** Points drawn per trace. */
const POINTS = 512;

interface Trace {
  at: number;
  /** x, y pairs in device pixels. */
  xy: Float32Array;
  /** Its share of light for its length: 1 for a trace no longer than INK lengths. */
  ink: number;
}

/**
 * The waveform across the width (both channels' mean), or the channels against each other
 * (Lissajous: mid up, side across, so mono is a vertical line).
 */
function scope(ctx: CanvasRenderingContext2D, mode: 'oscilloscope' | 'lissajous'): Renderer {
  let w = 1;
  let h = 1;
  let dpr = 1;
  const traces: Trace[] = [];
  const l = new Float32Array(VIZ_BINS);
  const r = new Float32Array(VIZ_BINS);
  let seen = 0;
  const trace = (at: number, timeL: Uint8Array, timeR: Uint8Array): Trace => {
    waveform(timeL, l);
    waveform(timeR, r);
    const size = Math.min(w, h);
    const xy = new Float32Array(POINTS * 2);
    let length = 0;
    for (let p = 0; p < POINTS; p++) {
      const i = Math.floor((p * VIZ_BINS) / POINTS);
      const a = l[i] ?? 0;
      const b = r[i] ?? 0;
      const x =
        mode === 'oscilloscope' ? (p / (POINTS - 1)) * w : w / 2 + (b - a) * 0.7071 * size * 0.42;
      const y =
        mode === 'oscilloscope'
          ? h / 2 - ((a + b) / 2) * h * 0.4
          : h / 2 - (a + b) * 0.7071 * size * 0.42;
      if (p > 0) length += Math.hypot(x - (xy[2 * p - 2] ?? x), y - (xy[2 * p - 1] ?? y));
      xy[2 * p] = x;
      xy[2 * p + 1] = y;
    }
    const most = INK * (mode === 'oscilloscope' ? w : size);
    return { at, xy, ink: Math.min(1, most / Math.max(1, length)) };
  };
  return {
    backend: 'canvas2d',
    resize(width, height, ratio) {
      w = width;
      h = height;
      dpr = ratio;
      traces.length = 0;
    },
    draw(now, _dt, colors) {
      const f = latest();
      if (f && f.at !== seen) {
        seen = f.at;
        traces.push(trace(f.at, f.frame.timeL, f.frame.timeR));
      }
      // Gone once under 1% of the light.
      while (traces.length && now - (traces[0]?.at ?? now) > TRACE_S * 1000 * 4.6) traces.shift();
      ctx.clearRect(0, 0, w, h);
      ctx.lineWidth = Math.max(1, 1.5 * dpr);
      ctx.lineJoin = 'round';
      const share = 1 / 60 / TRACE_S;
      for (const [k, tr] of traces.entries()) {
        const age = (now - tr.at) / 1000;
        const alpha = Math.min(1, GAIN * share * Math.exp(-age / TRACE_S) * tr.ink);
        ctx.strokeStyle = css(
          mix(colors.low, colors.high, k === traces.length - 1 ? 0 : 0.6),
          alpha,
        );
        ctx.beginPath();
        ctx.moveTo(tr.xy[0] ?? 0, tr.xy[1] ?? 0);
        for (let p = 1; p < POINTS; p++) ctx.lineTo(tr.xy[2 * p] ?? 0, tr.xy[2 * p + 1] ?? 0);
        ctx.stroke();
      }
      return traces.length > 0;
    },
    dispose() {
      traces.length = 0;
    },
  };
}

/** The spectrogram keeps this many rows: about 8.5 s at the engine's 60 frames a second. */
const ROWS = 512;
/** Frequency columns across the width. */
const COLUMNS = 512;

/** Lows at the left, the newest row at the top, falling: 2D, one row per engine frame. */
function spectrogram2d(ctx: CanvasRenderingContext2D): Renderer {
  let w = 1;
  let h = 1;
  let rowH = 1;
  const column = new Column(COLUMNS);
  const row = new OffscreenCanvas(COLUMNS, 1);
  const rowCtx = row.getContext('2d');
  const pixels = new ImageData(COLUMNS, 1);
  let seen = 0;
  return {
    backend: 'canvas2d',
    resize(width, height) {
      w = width;
      h = height;
      rowH = Math.max(1, Math.round(h / ROWS));
      ctx.clearRect(0, 0, w, h);
    },
    draw(_now, _dt, colors) {
      const f = latest();
      if (!f || f.at === seen || !rowCtx) return false;
      const dt = seen ? Math.min(0.1, Math.max(0.005, (f.at - seen) / 1000)) : 1 / 60;
      seen = f.at;
      column.update(
        Array.from(f.frame.freq, (v) => v / 255),
        f.frame.rate,
        dt,
      );
      for (let i = 0; i < COLUMNS; i++) {
        const v = column.values[i] ?? 0;
        const c = mix(colors.low, colors.high, v);
        pixels.data[i * 4] = c[0] * 255;
        pixels.data[i * 4 + 1] = c[1] * 255;
        pixels.data[i * 4 + 2] = c[2] * 255;
        pixels.data[i * 4 + 3] = v * 255;
      }
      rowCtx.putImageData(pixels, 0, 0);
      // Down one row (`copy` clears what the shifted image leaves), then the new row on top.
      ctx.globalCompositeOperation = 'copy';
      ctx.drawImage(ctx.canvas, 0, 0, w, h - rowH, 0, rowH, w, h - rowH);
      ctx.globalCompositeOperation = 'source-over';
      ctx.drawImage(row, 0, 0, w, rowH);
      return false;
    },
    dispose() {
      // nothing held beyond the canvas
    },
  };
}

const VERTEX = `#version 300 es
out vec2 uv;
void main() {
  vec2 p = vec2(float(gl_VertexID & 1), float(gl_VertexID >> 1));
  uv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

// The history is a ring of rows; `head` is the newest row, and `lag` how far it still has to fall
// into place (1..0), so the waterfall moves smoothly between engine frames.
const FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv;
uniform sampler2D history;
uniform float head;
uniform float lag;
uniform vec3 low;
uniform vec3 high;
out vec4 color;
void main() {
  float rows = float(textureSize(history, 0).y);
  float back = (1.0 - uv.y) * (rows - 1.0) + lag;
  float v = texture(history, vec2(uv.x, (head + 0.5 - back) / rows)).r;
  color = vec4(mix(low, high, v) * v, v);
}`;

/** The spectrogram in WebGL2: the rows live in a texture; a frame is one draw call. */
function spectrogramGl(gl: WebGL2RenderingContext): Renderer {
  const shader = (type: number, source: string): WebGLShader => {
    const s = gl.createShader(type);
    if (!s) throw new Error('shader');
    gl.shaderSource(s, source);
    gl.compileShader(s);
    return s;
  };
  const program = gl.createProgram();
  gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error('webgl2 program');
  gl.useProgram(program);
  const at = (name: string): WebGLUniformLocation | null => gl.getUniformLocation(program, name);
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.R8, COLUMNS, ROWS, 0, gl.RED, gl.UNSIGNED_BYTE, null);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
  gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.REPEAT);
  const column = new Column(COLUMNS);
  const bytes = new Uint8Array(COLUMNS);
  let head = 0;
  let seen = 0;
  let span = 1000 / 60;
  return {
    backend: 'webgl2',
    resize(width, height) {
      gl.viewport(0, 0, width, height);
    },
    draw(now, _dt, colors) {
      const f = latest();
      if (f && f.at !== seen) {
        if (seen) span = Math.min(100, Math.max(5, f.at - seen));
        seen = f.at;
        column.update(
          Array.from(f.frame.freq, (v) => v / 255),
          f.frame.rate,
          span / 1000,
        );
        for (let i = 0; i < COLUMNS; i++) bytes[i] = (column.values[i] ?? 0) * 255;
        head = (head + 1) % ROWS;
        gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, head, COLUMNS, 1, gl.RED, gl.UNSIGNED_BYTE, bytes);
      }
      // The newest row slides in over one engine frame.
      const slid = seen ? Math.min(1, (now - seen) / span) : 1;
      gl.uniform1f(at('head'), head);
      gl.uniform1f(at('lag'), 1 - slid);
      gl.uniform3f(at('low'), ...colors.low);
      gl.uniform3f(at('high'), ...colors.high);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
      return slid < 1;
    },
    dispose() {
      gl.deleteTexture(texture);
      gl.deleteProgram(program);
    },
  };
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  r: number;
  shade: number;
}

/** Shades of the two colors particles are drawn in. */
const SHADES = 6;

/**
 * Motes rising out of a ring in the middle. How many are born follows the guarded level, and each
 * fades in and out over its life, so their light changes slowly; the bass only speeds them up.
 */
function particles(ctx: CanvasRenderingContext2D): Renderer {
  let w = 1;
  let h = 1;
  let dpr = 1;
  let max = 100;
  const a = new Analysis(16);
  const spectrum = new Float32Array(VIZ_BINS);
  const motes: Particle[] = [];
  let owed = 0;
  return {
    backend: 'canvas2d',
    resize(width, height, ratio) {
      w = width;
      h = height;
      dpr = ratio;
      max = Math.round(Math.min(600, Math.max(40, (w * h) / (dpr * dpr) / 4000)));
    },
    draw(now, dt, colors) {
      a.update(spectrumAt(now, spectrum), rateNow(), dt);
      const size = Math.min(w, h);
      // Born at a rate that would hold `max × level` alive, at 2.5 s of life on average.
      owed += (a.level * max * dt) / 2.5;
      while (owed >= 1 && motes.length < max) {
        owed -= 1;
        const angle = Math.random() * Math.PI * 2;
        const r0 = size * (0.08 + Math.random() * 0.1);
        const speed = (0.04 + Math.random() * 0.06) * size;
        motes.push({
          x: w / 2 + Math.cos(angle) * r0,
          y: h / 2 + Math.sin(angle) * r0,
          vx: Math.cos(angle) * speed,
          vy: Math.sin(angle) * speed,
          age: 0,
          life: 1.5 + Math.random() * 2,
          r: (1 + Math.random() * 2.5) * dpr,
          shade: Math.floor(Math.random() * SHADES),
        });
      }
      owed = Math.min(owed, 1);
      const push = 1 + a.bass * 2.5;
      for (let i = motes.length - 1; i >= 0; i--) {
        const m = motes[i];
        if (!m) continue;
        m.age += dt;
        if (m.age >= m.life) {
          motes.splice(i, 1);
          continue;
        }
        m.x += m.vx * dt * push;
        m.y += m.vy * dt * push - size * 0.01 * dt;
      }
      ctx.clearRect(0, 0, w, h);
      for (let s = 0; s < SHADES; s++) {
        ctx.fillStyle = css(mix(colors.low, colors.high, s / (SHADES - 1)));
        for (const m of motes) {
          if (m.shade !== s) continue;
          const fadeIn = Math.min(1, m.age / 0.4);
          const fadeOut = Math.min(1, (m.life - m.age) / (m.life * 0.4));
          ctx.globalAlpha = 0.85 * fadeIn * fadeOut;
          ctx.beginPath();
          ctx.arc(m.x, m.y, m.r, 0, Math.PI * 2);
          ctx.fill();
        }
      }
      ctx.globalAlpha = 1;
      return motes.length > 0 || !a.settled;
    },
    dispose() {
      motes.length = 0;
    },
  };
}
