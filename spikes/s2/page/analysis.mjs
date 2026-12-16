// S2 signal analysis for the 441 Hz gapless sine (shared by the Electron page and Node).
// Self-check: `node spikes/s2/page/analysis.mjs`.

const F = 441;

/** Least-squares fit x[n] ≈ a·sin(ωn) + b·cos(ωn) over [from, to) with absolute n. */
function fit(x, rate, from, to) {
  const w = (2 * Math.PI * F) / rate;
  let ss = 0, sc = 0, cc = 0, xs = 0, xc = 0;
  for (let n = from; n < to; n++) {
    const s = Math.sin(w * n), c = Math.cos(w * n), v = x[n];
    ss += s * s; sc += s * c; cc += c * c; xs += v * s; xc += v * c;
  }
  const det = ss * cc - sc * sc;
  const a = (xs * cc - xc * sc) / det, b = (xc * ss - xs * sc) / det;
  return { a, b, A: Math.hypot(a, b), phi: Math.atan2(b, a), at: (n) => a * Math.sin(w * n) + b * Math.cos(w * n) };
}

const mod = (v, m) => ((v % m) + m) % m;

/**
 * Where does the reference signal start inside a decoded file, and how much is appended?
 * Reference: x[m] = A·sin(2π·441·m/rate) for m in [0, expected). Returns lead (frames before
 * reference sample 0) and trail (frames after the last reference sample).
 */
export function analyzeDecoded(x, rate, expected) {
  const P = rate / F, w = (2 * Math.PI) / P;
  const mid = Math.floor(x.length / 3);
  const m = fit(x, rate, mid, mid + Math.round(P * 200));
  let onset = 0;
  while (onset < x.length && Math.abs(x[onset]) < 0.5 * m.A) onset++;
  const coarse = onset - P / 12; // a phase-0 sine first reaches A/2 after P/12 samples
  const base = mod(-m.phi / w, P);
  const lead = base + Math.round((coarse - base) / P) * P;
  const edge = (from) => {
    let e = 0;
    for (let n = from; n < from + 256; n++) e = Math.max(e, Math.abs(x[n] - m.at(n)));
    return +(e / m.A).toFixed(3);
  };
  const L = Math.round(lead);
  return {
    frames: x.length,
    expected,
    lead: +lead.toFixed(2),
    trail: +(x.length - lead - expected).toFixed(2),
    amp: +m.A.toFixed(4),
    edgeErrStart: L >= 0 && L + 256 < x.length ? edge(L) : null,
    edgeErrEnd: L + expected - 256 >= 0 && L + expected <= x.length ? edge(L + expected - 256) : null,
  };
}

/**
 * Measure the join of the sine around `seam` (approximate output frame where track 2 begins).
 * gap > 0: samples of silence/garbage inserted; gap < 0: samples lost or overlapped.
 */
export function analyzeJoin(y, rate, seam, opts = {}) {
  const P = rate / F, w = (2 * Math.PI) / P;
  const lo = seam - (opts.before ?? 3000), hi = seam + (opts.after ?? 6000);
  const m1 = fit(y, rate, lo - 6000, lo), m2 = fit(y, rate, hi, hi + 6000);
  const A = (m1.A + m2.A) / 2, tol = 0.1 * A;
  let e1 = -1, s2 = -1, maxResid = 0, maxStep = 0;
  for (let n = lo; n < hi; n++) {
    const r1 = Math.abs(y[n] - m1.at(n)), r2 = Math.abs(y[n] - m2.at(n));
    if (e1 < 0 && r1 > tol) e1 = n;
    if (r2 > tol) s2 = n + 1;
    maxResid = Math.max(maxResid, Math.min(r1, r2));
    maxStep = Math.max(maxStep, Math.abs(y[n] - y[n - 1]));
  }
  const deltaMod = mod((m1.phi - m2.phi) / w, P);
  const disturbed = e1 < 0 || s2 < 0 ? 0 : Math.max(0, s2 - e1);
  let meanAbs = 0;
  for (let n = e1; n < s2; n++) meanAbs += Math.abs(y[n]);
  meanAbs = disturbed ? meanAbs / disturbed : 0;
  // Silence in the disturbed span means inserted samples; energy means overlap (two sources summed).
  const kind = disturbed === 0 ? 'clean' : meanAbs < 0.3 * ((2 * A) / Math.PI) ? 'gap' : 'overlap';
  const target = kind === 'overlap' ? -disturbed : disturbed;
  const gap = deltaMod + Math.round((target - deltaMod) / P) * P;
  return {
    gap: +gap.toFixed(1),
    gapMs: +((gap / rate) * 1000).toFixed(3),
    kind,
    disturbed,
    disturbedStart: e1 < 0 ? null : e1 - seam,
    maxResidRel: +(maxResid / A).toFixed(4),
    // 1.0 = steepest slope of the clean sine; a click shows up as ≫ 1.
    stepRatio: +(maxStep / (A * w)).toFixed(2),
    amp: +A.toFixed(4),
  };
}

/** Indices where a beep (|x| > thr) starts after ≥ quiet frames of silence (clicks fixture). */
export function beepOnsets(x, thr = 0.2, quiet = 2000) {
  const out = [];
  let last = -Infinity;
  for (let n = 0; n < x.length; n++) {
    if (Math.abs(x[n]) > thr) {
      if (n - last > quiet) out.push(n);
      last = n;
    }
  }
  return out;
}

// --- self-check ---------------------------------------------------------------------------
const isMain = typeof process !== 'undefined' && process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop());
if (isMain) {
  const assert = (c, msg) => { if (!c) throw new Error(msg); };
  for (const rate of [44100, 48000]) {
    const A = 0.125, w = (2 * Math.PI * F) / rate, seam = 50000, len = 100000;
    const sine = (m) => A * Math.sin(w * m);
    const make = (fn) => Float32Array.from({ length: len }, (_, n) => fn(n));
    const cases = [
      ['clean', 0, make(sine)],
      ['gap 37', 37, make((n) => (n < seam ? sine(n) : n < seam + 37 ? 0 : sine(n - 37)))],
      ['gap 1105', 1105, make((n) => (n < seam ? sine(n) : n < seam + 1105 ? 0 : sine(n - 1105)))],
      ['lost 20', -20, make((n) => (n < seam ? sine(n) : sine(n + 20)))],
      ['overlap 300', -300, make((n) => (n < seam ? sine(n) : 0) + (n >= seam - 300 ? sine(n + 300) : 0))],
    ];
    for (const [name, truth, y] of cases) {
      const r = analyzeJoin(y, rate, seam);
      assert(Math.abs(r.gap - truth) <= 1, `${rate} ${name}: got ${r.gap}, want ${truth}`);
    }
    const dec = make((n) => (n < 1105 ? 0 : n < 1105 + 80000 ? sine(n - 1105) : 0));
    const d = analyzeDecoded(dec, rate, 80000);
    assert(Math.abs(d.lead - 1105) < 0.5 && Math.abs(d.trail - (len - 81105)) < 0.5, `decoded ${JSON.stringify(d)}`);
  }
  const beeps = new Float32Array(48000 * 3);
  for (const at of [100, 48100, 96100]) beeps.fill(0.5, at, at + 400);
  assert(beepOnsets(beeps).join() === '100,48100,96100', 'beeps');
  console.log('analysis self-check ok');
}
