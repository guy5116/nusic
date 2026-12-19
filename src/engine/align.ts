// Pure DSP for engine v2 (ADR-008, ADR-221). No Web Audio here, so unit tests run on Node.

/**
 * Where `template` sits in `haystack`: the start index in [from, to] with the highest normalized
 * cross-correlation, and that peak (1 = identical up to scale; 0 for silence). Direct form:
 * |template| × (to − from) multiply-adds, which is 4 M for 2048 frames at ±20 ms and 48 kHz.
 * Yields to the event loop every `slice` lags, so a widened window never blocks the engine.
 * `second` is the best peak more than `apart` lags from the match: close to `peak`, the match
 * isn't unique (music that repeats), and the handoff doesn't trust it.
 */
export async function locate(
  template: Float32Array,
  haystack: Float32Array,
  from: number,
  to: number,
  slice = 4096,
  apart = Infinity,
): Promise<{ lag: number; peak: number; second: number }> {
  const n = template.length;
  const lo = Math.max(0, Math.floor(from));
  const hi = Math.min(haystack.length - n, Math.ceil(to));
  const peaks = new Float32Array(Math.max(0, hi - lo + 1));
  let tt = 0;
  for (const v of template) tt += v * v;
  // Sliding energy of the haystack window.
  let hh = 0;
  for (let i = lo; i < lo + n && i < haystack.length; i++) hh += (haystack[i] ?? 0) ** 2;
  // On periodic content several lags tie; the one nearest the middle (the estimate) wins.
  const mid = (lo + hi) / 2;
  let best = { lag: lo, peak: 0 };
  for (let lag = lo; lag <= hi; lag++) {
    if (lag > lo) hh += (haystack[lag + n - 1] ?? 0) ** 2 - (haystack[lag - 1] ?? 0) ** 2;
    let dot = 0;
    for (let i = 0; i < n; i++) dot += (template[i] ?? 0) * (haystack[lag + i] ?? 0);
    const norm = Math.sqrt(tt * Math.max(hh, 0));
    const peak = norm > 1e-12 ? dot / norm : 0;
    peaks[lag - lo] = peak;
    const tie = Math.abs(peak - best.peak) <= 1e-5;
    if ((!tie && peak > best.peak) || (tie && Math.abs(lag - mid) < Math.abs(best.lag - mid)))
      best = { lag, peak };
    if ((lag - lo) % slice === slice - 1) await new Promise((r) => setTimeout(r, 0));
  }
  let second = 0;
  for (let i = 0; i < peaks.length; i++)
    if (Math.abs(lo + i - best.lag) > apart) second = Math.max(second, peaks[i] ?? 0);
  return { ...best, second };
}

/** Root-mean-square level of a capture. */
export function rms(x: Float32Array): number {
  let sum = 0;
  for (const v of x) sum += v * v;
  return Math.sqrt(sum / Math.max(1, x.length));
}

/** The mean of a buffer's channels between two frames, as the tap captures it. */
export function monoSlice(channels: Float32Array[], from: number, to: number): Float32Array {
  const lo = Math.max(0, from);
  const out = new Float32Array(Math.max(0, to - lo));
  const k = 1 / Math.max(1, channels.length);
  for (const ch of channels)
    for (let i = 0; i < out.length; i++) out[i] = (out[i] ?? 0) + (ch[lo + i] ?? 0) * k;
  return out;
}

/**
 * Decoded size (ADR-008): float32 at the context rate, budgeted as stereo before decoding; the
 * transport checks the real size once decoded (ADR-590).
 */
export function decodedBytes(seconds: number, rate: number, channels = 2): number {
  return Math.ceil(seconds * rate) * channels * 4;
}

/**
 * An equal-power crossfade (phase-4 §4.1): out = cos(θ), in = sin(θ) for θ from 0 to π/2, so
 * out² + in² = 1 throughout. `n` points for `setValueCurveAtTime`.
 */
export function equalPower(n = 256): { out: Float32Array; in: Float32Array } {
  const out = new Float32Array(n);
  const inn = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const theta = (i / (n - 1)) * (Math.PI / 2);
    out[i] = Math.cos(theta);
    inn[i] = Math.sin(theta);
  }
  return { out, in: inn };
}
