// Measures a gapless join on a continuous sine split across two files (testing.md §4): a
// least-squares fit of the sine's phase on each side of the seam gives the shift; the span
// neither fit explains (|residual| > 10% of the amplitude) gives whole periods and tells silence
// (a gap) from two sources summed (an overlap). Ported from spikes/s2/page/analysis.mjs.

/** x[n] ≈ a·sin(ωn) + b·cos(ωn) over [from, to), with n absolute. */
function fit(
  x: ArrayLike<number>,
  w: number,
  from: number,
  to: number,
): { A: number; phi: number; at: (n: number) => number } {
  let ss = 0;
  let sc = 0;
  let cc = 0;
  let xs = 0;
  let xc = 0;
  for (let n = from; n < to; n++) {
    const s = Math.sin(w * n);
    const c = Math.cos(w * n);
    const v = x[n] ?? 0;
    ss += s * s;
    sc += s * c;
    cc += c * c;
    xs += v * s;
    xc += v * c;
  }
  const det = ss * cc - sc * sc;
  const a = (xs * cc - xc * sc) / det;
  const b = (xc * ss - xs * sc) / det;
  return {
    A: Math.hypot(a, b),
    phi: Math.atan2(b, a),
    at: (n) => a * Math.sin(w * n) + b * Math.cos(w * n),
  };
}

const mod = (v: number, m: number): number => ((v % m) + m) % m;

export interface Join {
  /** Frames inserted (> 0) or lost/overlapped (< 0) at the seam. */
  gap: number;
  gapMs: number;
  kind: 'clean' | 'gap' | 'overlap';
  /** Largest residual near the seam against the better fit, relative to the amplitude. */
  maxResidRel: number;
  /** Largest sample step relative to the sine's steepest slope (1 = clean; a click is ≫ 1). */
  stepRatio: number;
  amp: number;
}

/**
 * The join of a `freq` Hz sine around `seam` (the approximate frame where the second track
 * begins). Needs 9000 frames before the seam and 12000 after it.
 */
export function analyzeJoin(y: ArrayLike<number>, rate: number, seam: number, freq = 441): Join {
  const P = rate / freq;
  const w = (2 * Math.PI) / P;
  const lo = seam - 3000;
  const hi = seam + 6000;
  const m1 = fit(y, w, lo - 6000, lo);
  const m2 = fit(y, w, hi, hi + 6000);
  const A = (m1.A + m2.A) / 2;
  const tol = 0.1 * A;
  let e1 = -1;
  let s2 = -1;
  let maxResid = 0;
  let maxStep = 0;
  for (let n = lo; n < hi; n++) {
    const v = y[n] ?? 0;
    const r1 = Math.abs(v - m1.at(n));
    const r2 = Math.abs(v - m2.at(n));
    if (e1 < 0 && r1 > tol) e1 = n;
    if (r2 > tol) s2 = n + 1;
    maxResid = Math.max(maxResid, Math.min(r1, r2));
    maxStep = Math.max(maxStep, Math.abs(v - (y[n - 1] ?? 0)));
  }
  const deltaMod = mod((m1.phi - m2.phi) / w, P);
  const disturbed = e1 < 0 || s2 < 0 ? 0 : Math.max(0, s2 - e1);
  let meanAbs = 0;
  for (let n = e1; n < s2; n++) meanAbs += Math.abs(y[n] ?? 0);
  meanAbs = disturbed ? meanAbs / disturbed : 0;
  // Silence in the disturbed span means inserted samples; energy means two sources summed.
  const kind = disturbed === 0 ? 'clean' : meanAbs < 0.3 * ((2 * A) / Math.PI) ? 'gap' : 'overlap';
  const target = kind === 'overlap' ? -disturbed : disturbed;
  const gap = deltaMod + Math.round((target - deltaMod) / P) * P;
  return {
    gap,
    gapMs: (gap / rate) * 1000,
    kind,
    maxResidRel: maxResid / A,
    stepRatio: maxStep / (A * w),
    amp: A,
  };
}

/** Goertzel power of `freq` over x[from, from + len). */
export function goertzel(
  x: ArrayLike<number>,
  from: number,
  len: number,
  freq: number,
  rate: number,
): number {
  const c = 2 * Math.cos((2 * Math.PI * freq) / rate);
  let s1 = 0;
  let s2 = 0;
  for (let i = from; i < from + len; i++) {
    const s0 = (x[i] ?? 0) + c * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - c * s1 * s2;
}
