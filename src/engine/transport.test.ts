import { describe, expect, it } from 'vitest';
import type { MediaElementDeck } from './deck';
import { searchWindow } from './transport';

const el = (seekedAway: boolean, approximateSeek: boolean, duration: number): MediaElementDeck =>
  ({ seekedAway, approximateSeek, element: { duration } }) as unknown as MediaElementDeck;
const buffer = (duration: number): AudioBuffer => ({ duration }) as AudioBuffer;

describe('the handoff search window (ADR-018, ADR-223)', () => {
  it('is ±20 ms before any seek, and after a seek on an exact format', () => {
    expect(searchWindow(el(false, true, 1008), buffer(180))).toBe(0.02);
    expect(searchWindow(el(true, false, 180), buffer(180))).toBe(0.02);
  });

  it('widens by the class bound after a seek on an approximate format, up to ±3 s', () => {
    expect(searchWindow(el(true, true, 180.5), buffer(180))).toBeCloseTo(1.82);
    expect(searchWindow(el(true, true, 30), buffer(30))).toBeCloseTo(0.52);
    expect(searchWindow(el(true, true, 600), buffer(600))).toBe(3);
  });

  it('skips the handoff after a seek when the element duration is a bitrate guess', () => {
    expect(searchWindow(el(true, true, 1008), buffer(180))).toBeNull();
    expect(searchWindow(el(true, true, NaN), buffer(180))).toBeNull();
  });
});
