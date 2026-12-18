import { describe, expect, it } from 'vitest';
import { barPath, chapterAt } from './peaks';

/** [x, top, height] of each bar in a path. */
const bars = (d: string): number[][] =>
  [...d.matchAll(/M(\d+) ([\d.]+)h2v([\d.]+)h-2z/g)].map((m) => m.slice(1).map(Number));

describe('barPath', () => {
  it('draws one bar per 3 px, each the loudest block it covers, centred and scaled to the loudest', () => {
    const peaks = Uint8Array.from([0, 64, 128, 32, 255, 0]);
    expect(bars(barPath(peaks, 9))).toEqual([
      [0, 37.5, 25.1], // max(0, 64) of 255
      [3, 24.9, 50.2], // max(128, 32)
      [6, 0, 100], // max(255, 0)
    ]);
  });

  it('keeps silence as a thin line, scales a quiet song to the full height', () => {
    expect(bars(barPath(Uint8Array.from([0, 0]), 6)).map((b) => b[2])).toEqual([6, 6]);
    expect(bars(barPath(Uint8Array.from([10, 20]), 6)).map((b) => b[2])).toEqual([50, 100]);
  });

  it('repeats blocks across bars for a short song, a whole pitch apart', () => {
    const b = bars(barPath(Uint8Array.from([255, 51]), 20)); // 6 bars; 2 px left over
    expect(b.map((x) => x[0])).toEqual([0, 3, 6, 9, 12, 15]);
    expect(b.map((x) => x[2])).toEqual([100, 100, 100, 20, 20, 20]);
  });

  it('leaves out the bar where each chapter starts, never the first', () => {
    const peaks = new Uint8Array(100).fill(200);
    const xs = bars(barPath(peaks, 30, [0, 0.25, 0.55, 1])).map((b) => b[0]);
    expect(xs).toEqual([0, 3, 9, 12, 18, 21, 24, 27]); // bars 2 (x 6) and 5 (x 15) are gaps
  });

  it('draws nothing without peaks or room', () => {
    expect(barPath(new Uint8Array(0), 300)).toBe('');
    expect(barPath(Uint8Array.from([1]), 2)).toBe('');
  });
});

it('chapterAt finds the chapter that started last by then', () => {
  const chapters = [
    { ms: 0, title: 'Intro' },
    { ms: 5000, title: 'Verse' },
  ];
  expect(chapterAt(chapters, 4999)?.title).toBe('Intro');
  expect(chapterAt(chapters, 5000)?.title).toBe('Verse');
  expect(chapterAt([{ ms: 1000, title: 'Late' }], 0)).toBeUndefined();
});
