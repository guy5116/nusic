// What the visualizers draw (phase-7 §7.2), from the engine's frames: log-frequency bars with
// attack, release and peak caps, the two channels' waveforms, a spectrogram column and an overall
// level. Pure, so it is tested without a canvas.
//
// Photosensitivity (security.md §8, ADR-472): nothing may change luminance faster than 3 Hz. Bars
// are lit area, so each group of neighbouring bars keeps its mean height on an envelope that
// follows the music only below 3 Hz (two one-pole stages); the bars move about that mean freely,
// at a reduced depth. Particles take their light from the same envelope. Lines and the
// spectrogram light little area per frame and are drawn with persistence (renderers.ts).

/** The bars span 30 Hz to 16 kHz, log-spaced. */
const LOW_HZ = 30;
const HIGH_HZ = 16_000;
/** Bars rise fast and fall slowly: their time constants in seconds. */
const ATTACK_S = 0.04;
const RELEASE_S = 0.3;
/** Each envelope stage's time constant: −16 dB at 3 Hz across both, −25 dB at 5 Hz. */
export const ENVELOPE_S = 0.15;
/** Bars per guarded group, and how far a bar may stand from its group's mean (0..1). */
const GROUP = 4;
const DEPTH = 0.45;
/** Peak caps fall this much of the height a second, after holding for HOLD_S. */
const PEAK_FALL = 0.45;
const HOLD_S = 0.35;

/** One-pole smoothing factor for a step of `dt` seconds at time constant `tau`. */
const follow = (dt: number, tau: number): number => 1 - Math.exp(-dt / tau);

/**
 * For `n` bands, the fractional FFT bins each spans: log-spaced from 30 Hz to 16 kHz, or to the
 * top bin when the rate is lower. `bins` is the spectrum's length (half the FFT size).
 */
export function logBands(n: number, rate: number, bins: number): [number, number][] {
  const hz = rate / 2 / bins;
  const top = Math.min(HIGH_HZ, (bins - 1) * hz);
  const edge = (i: number): number => (LOW_HZ * (top / LOW_HZ) ** (i / n)) / hz;
  return Array.from({ length: n }, (_, i) => [edge(i), edge(i + 1)]);
}

/** A band's level: its loudest bin, or between the two nearest bins when it is narrower than two. */
export function bandLevel(spectrum: ArrayLike<number>, [lo, hi]: [number, number]): number {
  if (hi - lo < 2) {
    const c = (lo + hi) / 2;
    const i = Math.floor(c);
    const a = spectrum[i] ?? 0;
    const b = spectrum[i + 1] ?? a;
    return a + (b - a) * (c - i);
  }
  let max = 0;
  for (let i = Math.floor(lo); i < Math.ceil(hi); i++) max = Math.max(max, spectrum[i] ?? 0);
  return max;
}

/** A spectrum byte (0..255 over the analyser's dB range) as a height, with some contrast. */
const shape = (v: number): number => Math.min(1, Math.max(0, v)) ** 1.6;

export class Analysis {
  /** Each bar's height 0..1, after the guard; its peak cap. */
  readonly bars: Float32Array;
  readonly peaks: Float32Array;
  /** The guarded overall level and low-frequency level, 0..1 (particles). */
  level = 0;
  bass = 0;
  private readonly raw: Float32Array;
  private readonly held: Float32Array;
  /** Two envelope stages per group. */
  private readonly env: Float32Array;
  private bands: [number, number][] = [];
  private rate = 0;

  constructor(readonly count: number) {
    this.bars = new Float32Array(count);
    this.peaks = new Float32Array(count);
    this.raw = new Float32Array(count);
    this.held = new Float32Array(count);
    this.env = new Float32Array(Math.ceil(count / GROUP) * 2);
  }

  /** `spectrum`: 0..1 per bin at sample rate `rate`; `dt`: seconds since the last update. */
  update(spectrum: ArrayLike<number>, rate: number, dt: number): void {
    if (rate !== this.rate) {
      this.rate = rate;
      this.bands = logBands(this.count, rate, spectrum.length);
    }
    const up = follow(dt, ATTACK_S);
    const down = follow(dt, RELEASE_S);
    const env = follow(dt, ENVELOPE_S);
    for (let i = 0; i < this.count; i++) {
      const band = this.bands[i];
      const x = band ? shape(bandLevel(spectrum, band)) : 0;
      const y = this.raw[i] ?? 0;
      this.raw[i] = y + (x - y) * (x > y ? up : down);
    }
    let level = 0;
    for (let g = 0; g * GROUP < this.count; g++) {
      const from = g * GROUP;
      const to = Math.min(this.count, from + GROUP);
      let mean = 0;
      for (let i = from; i < to; i++) mean += this.raw[i] ?? 0;
      mean /= to - from;
      const e1 = (this.env[2 * g] ?? 0) + (mean - (this.env[2 * g] ?? 0)) * env;
      const e2 = (this.env[2 * g + 1] ?? 0) + (e1 - (this.env[2 * g + 1] ?? 0)) * env;
      this.env[2 * g] = e1;
      this.env[2 * g + 1] = e2;
      for (let i = from; i < to; i++) {
        const h = Math.min(1, Math.max(0, e2 + DEPTH * ((this.raw[i] ?? 0) - mean)));
        this.bars[i] = h;
        const p = this.peaks[i] ?? 0;
        if (h >= p) {
          this.peaks[i] = h;
          this.held[i] = HOLD_S;
        } else if ((this.held[i] ?? 0) > 0) this.held[i] = (this.held[i] ?? 0) - dt;
        else this.peaks[i] = Math.max(h, p - PEAK_FALL * dt);
      }
      level += e2 * (to - from);
      if (g === 0) this.bass = e2;
    }
    this.level = level / this.count;
  }

  /** Whether nothing is left to draw: every bar and cap down. */
  get settled(): boolean {
    return this.peaks.every((p) => p < 0.002) && this.env.every((e) => e < 0.002);
  }
}

/**
 * A spectrogram column: `rows` log-spaced bands, 0..1, low frequencies first. Each band is held on
 * the same two-pole envelope as the bars' groups, so successive columns, and so every pixel the
 * history scrolls past, change light below 3 Hz: a strobe makes no stripes (ADR-472).
 */
export class Column {
  readonly values: Float32Array;
  private readonly first: Float32Array;
  private bands: [number, number][] = [];
  private rate = 0;

  constructor(readonly rows: number) {
    this.values = new Float32Array(rows);
    this.first = new Float32Array(rows);
  }

  /** `dt`: seconds since the last column. */
  update(spectrum: ArrayLike<number>, rate: number, dt: number): void {
    if (rate !== this.rate) {
      this.rate = rate;
      this.bands = logBands(this.rows, rate, spectrum.length);
    }
    const env = follow(dt, ENVELOPE_S);
    for (let i = 0; i < this.rows; i++) {
      const band = this.bands[i];
      const x = band ? shape(bandLevel(spectrum, band)) : 0;
      const e1 = (this.first[i] ?? 0) + (x - (this.first[i] ?? 0)) * env;
      this.first[i] = e1;
      this.values[i] = (this.values[i] ?? 0) + (e1 - (this.values[i] ?? 0)) * env;
    }
  }
}

/**
 * The frame-rate cap: given `due` (when the next frame may draw, ms), whether a display frame at
 * `now` draws, as the next `due`, or null to skip it. One frame per `interval` on average whatever
 * the display's rate; a frame up to 1 ms early is on time, so a display at the cap draws every one.
 * A late frame doesn't buy a burst: the debt is forgiven past half an interval.
 */
export function pace(due: number, now: number, interval: number): number | null {
  if (now < due - 1) return null;
  return Math.max(due + interval, now + interval / 2);
}

/** Samples of a channel as −1..1 (128 is silence). */
export function waveform(bytes: ArrayLike<number>, out: Float32Array): Float32Array {
  for (let i = 0; i < out.length; i++) out[i] = ((bytes[i] ?? 128) - 128) / 128;
  return out;
}

/**
 * The most general flashes (WCAG 2.3.1) in any one second of a luminance series: a flash is a
 * pair of opposing changes of at least `step` (WCAG's 0.1) in relative luminance where the darker
 * side is below 0.8. Changes are counted between turning points, so a slow drift is never one. A
 * smaller `step` counts gentler turns: the beat glow's test, whose rule is any change (ADR-506).
 */
export function maxFlashesPerSecond(
  times: readonly number[],
  lum: readonly number[],
  step = 0.1,
): number {
  const changes: number[] = [];
  let lo = lum[0] ?? 0;
  let hi = lo;
  let dir = 0; // +1 the last change rose, −1 it fell, 0 none yet
  for (let i = 1; i < lum.length; i++) {
    const v = lum[i] ?? 0;
    hi = Math.max(hi, v);
    lo = Math.min(lo, v);
    const fell = dir >= 0 && hi - v >= step && v < 0.8;
    const rose = dir <= 0 && v - lo >= step && lo < 0.8;
    if (!fell && !rose) continue;
    changes.push(times[i] ?? 0);
    dir = fell ? -1 : 1;
    lo = v;
    hi = v;
  }
  let most = 0;
  for (let a = 0, b = 0; b < changes.length; b++) {
    while ((changes[b] ?? 0) - (changes[a] ?? 0) >= 1000) a++;
    most = Math.max(most, b - a + 1);
  }
  return Math.floor(most / 2);
}
