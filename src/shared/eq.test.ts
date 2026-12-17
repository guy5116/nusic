import { describe, expect, it } from 'vitest';
import {
  autoPreamp,
  EqEditSchema,
  GRAPHIC_FREQS,
  GRAPHIC_Q,
  graphic,
  isGraphic,
  parseParametricEq,
  preampOf,
  responseDb,
} from './eq';

// As AutoEQ writes it (CRLF, a BOM from some editors).
const AUTOEQ = [
  '﻿Preamp: -6.4 dB',
  'Filter 1: ON LSC Fc 105 Hz Gain 6.0 dB Q 0.70',
  'Filter 2: ON PK Fc 2890 Hz Gain -3.2 dB Q 2.24',
  'Filter 3: ON HSC Fc 10000 Hz Gain 1.5 dB Q 0.70',
  '',
].join('\r\n');

describe('AutoEQ ParametricEQ.txt', () => {
  it('reads the preamp and the filters', () => {
    const r = parseParametricEq(AUTOEQ);
    expect(r).toEqual({
      ok: true,
      value: {
        preampDb: -6.4,
        filters: [
          { type: 'lowshelf', freq: 105, gain: 6, q: 0.7 },
          { type: 'peaking', freq: 2890, gain: -3.2, q: 2.24 },
          { type: 'highshelf', freq: 10000, gain: 1.5, q: 0.7 },
        ],
      },
    });
  });

  it("skips comments, blank lines and OFF filters; shelves without a Q get Web Audio's slope", () => {
    const r = parseParametricEq(
      '# headphones\n\nFilter: ON LS Fc 80 Hz Gain 3 dB\nFilter 2: OFF PK Fc 1000 Hz Gain 9 dB Q 1\n',
    );
    expect(r.ok && r.value).toEqual({
      preampDb: 0,
      filters: [{ type: 'lowshelf', freq: 80, gain: 3, q: Math.SQRT1_2 }],
    });
  });

  it('refuses anything else, with the line it stopped at', () => {
    const bad = (text: string) => {
      const r = parseParametricEq(text);
      return r.ok ? null : r.error;
    };
    expect(bad('Preamp: -3 dB\nFilter 1: ON LP Fc 100 Hz Gain 0 dB Q 1')).toEqual({
      code: 'EQ_UNREADABLE',
      messageKey: 'error.eq.unreadable',
      detail: '2',
    });
    expect(bad('Filter 1: ON PK Fc 100 Hz Gain 3 dB')?.detail).toBe('1'); // a peak needs a Q
    expect(bad('Filter 1: ON PK Fc 5 Hz Gain 3 dB Q 1')?.detail).toBe('1'); // out of range
    expect(bad('<html>')?.code).toBe('EQ_UNREADABLE');
    expect(bad('Preamp: -3 dB')?.code).toBe('EQ_EMPTY');
    const many = Array.from({ length: 33 }, () => 'Filter: ON PK Fc 100 Hz Gain 1 dB Q 1');
    expect(bad(many.join('\n'))?.code).toBe('EQ_TOO_MANY');
  });
});

describe('the graphic EQ and auto-preamp', () => {
  it('has ten octave bands from 31 Hz to 16 kHz', () => {
    const f = graphic([1, 2]);
    expect(f.map((x) => x.freq)).toEqual([...GRAPHIC_FREQS]);
    expect(f.map((x) => x.gain)).toEqual([1, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
    expect(f.every((x) => x.type === 'peaking' && x.q === GRAPHIC_Q)).toBe(true);
    expect(isGraphic(f)).toBe(true);
    expect(isGraphic(graphic([13]))).toBe(false); // ±12 dB
    expect(isGraphic(f.slice(1))).toBe(false);
  });

  it('only accepts the ten bands as a graphic edit', () => {
    expect(EqEditSchema.safeParse({ kind: 'graphic', filters: graphic([]) }).success).toBe(true);
    const moved = graphic([]).map((f, i) => (i === 0 ? { ...f, freq: 40 } : f));
    expect(EqEditSchema.safeParse({ kind: 'graphic', filters: moved }).success).toBe(false);
    expect(EqEditSchema.safeParse({ kind: 'parametric', filters: moved }).success).toBe(true);
  });

  it('follows Web Audio: a peak reaches its gain at its frequency, a shelf half of it at its own', () => {
    expect(responseDb(graphic([0, 0, 0, 0, 0, 12]), 1000)).toBeCloseTo(12, 9);
    expect(responseDb(graphic([0, 0, 0, 0, 0, 12]), 31)).toBeCloseTo(0, 1);
    const low = { type: 'lowshelf', freq: 105, gain: 6, q: 0.7 } as const;
    expect(responseDb([low], 105)).toBeCloseTo(3, 6);
    expect(responseDb([low], 20)).toBeCloseTo(6, 1);
    expect(responseDb([{ ...low, type: 'highshelf' }], 20)).toBeCloseTo(0, 1);
  });

  it('is −(largest positive gain) of the response, so overlapping boosts count', () => {
    expect(autoPreamp(graphic([6]))).toBeCloseTo(-6, 9);
    expect(autoPreamp(graphic(GRAPHIC_FREQS.map(() => 12)))).toBeLessThan(-18);
    expect(autoPreamp(graphic([-6, -3]))).toBe(-0);
    // A file may ask for more headroom than that, never less.
    expect(preampOf({ filters: graphic([6]), preampDb: 0 })).toBeCloseTo(-6, 9);
    expect(preampOf({ filters: graphic([6]), preampDb: -7.5 })).toBe(-7.5);
  });
});
