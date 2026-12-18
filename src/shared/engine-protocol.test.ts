import { describe, expect, it } from 'vitest';
import { ToEngineSchema, VIZ_BINS, VizMessageSchema } from './engine-protocol';

describe('visualizer messages on the engine port (ADR-471)', () => {
  const frame = {
    type: 'viz',
    t: 1,
    rate: 48_000,
    freq: new Uint8Array(VIZ_BINS),
    timeL: new Uint8Array(VIZ_BINS),
    timeR: new Uint8Array(VIZ_BINS),
  };

  it('take a frame of three 1,024-byte arrays and a positive rate', () => {
    expect(VizMessageSchema.safeParse(frame).success).toBe(true);
  });

  it('refuse a frame of the wrong shape', () => {
    for (const bad of [
      { ...frame, freq: new Uint8Array(VIZ_BINS - 1) },
      { ...frame, timeL: new Float32Array(VIZ_BINS) },
      { ...frame, timeR: Array.from({ length: VIZ_BINS }, () => 0) },
      { ...frame, rate: 0 },
      { ...frame, type: 'deck' },
    ])
      expect(VizMessageSchema.safeParse(bad).success).toBe(false);
  });

  it('take only a subscribe or an unsubscribe from a peer', () => {
    expect(ToEngineSchema.safeParse({ type: 'viz.subscribe' }).success).toBe(true);
    expect(ToEngineSchema.safeParse({ type: 'viz.unsubscribe' }).success).toBe(true);
    for (const bad of [{ type: 'play' }, { type: 'viz' }, 'viz.subscribe', null])
      expect(ToEngineSchema.safeParse(bad).success).toBe(false);
  });
});
