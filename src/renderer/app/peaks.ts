// The waveform seek bar's drawing (phase-7 §7.3, ADR-480): bars from the analyzer's peaks (one
// byte per 100 ms, ADR-235), and the chapter under a time.
import type { Chapter } from '../../shared/player';

/** A bar every this many CSS pixels at least, BAR_WIDTH of it drawn. */
export const BAR_PITCH = 3;
export const BAR_WIDTH = 2;
/** Silence still shows as a line: no bar is shorter than this share of the height. */
const FLOOR = 0.06;

/**
 * An SVG path `width` CSS px wide and 100 units high: one bar per BAR_PITCH px, each the loudest
 * block it covers against the song's loudest, centred on the middle line. Bars sit on whole
 * pixels a whole pitch apart, so edges stay sharp and every gap is the same; what is left over
 * (under a pitch) stays empty at the end. Where a chapter starts (`cuts`, shares of the song after
 * its start) the bar is left out: the wider gap marks it.
 */
export function barPath(peaks: Uint8Array, width: number, cuts: readonly number[] = []): string {
  const n = Math.floor(width / BAR_PITCH);
  if (n < 1 || peaks.length === 0) return '';
  let max = 1;
  for (const p of peaks) if (p > max) max = p;
  const gaps = new Set(cuts.filter((c) => c > 0 && c < 1).map((c) => Math.floor(c * n)));
  let d = '';
  for (let i = 0; i < n; i++) {
    if (gaps.has(i)) continue;
    const from = Math.floor((i * peaks.length) / n);
    const to = Math.max(from + 1, Math.floor(((i + 1) * peaks.length) / n));
    let m = 0;
    for (let j = from; j < to; j++) m = Math.max(m, peaks[j] ?? 0);
    const h = Math.max(FLOOR, m / max) * 100;
    const x = String(i * BAR_PITCH);
    d += `M${x} ${(50 - h / 2).toFixed(1)}h${String(BAR_WIDTH)}v${h.toFixed(1)}h-${String(BAR_WIDTH)}z`;
  }
  return d;
}

/** The chapter playing at `ms`: the last that starts by then. */
export function chapterAt(chapters: readonly Chapter[], ms: number): Chapter | undefined {
  return chapters.findLast((c) => c.ms <= ms);
}
