import { describe, expect, it } from 'vitest';
import { MILKDROP_PRESETS } from '../shared/layout';
import { PRESETS, presetAt } from './presets';

describe('Milkdrop presets', () => {
  it('number as the setting expects', () => {
    expect(PRESETS.length).toBe(MILKDROP_PRESETS);
  });

  it.skipIf(MILKDROP_PRESETS === 0)('cycle from the chosen one and wrap around', () => {
    expect(presetAt(1, 0)).toBe(0);
    expect(presetAt(MILKDROP_PRESETS, 1)).toBe(0);
    expect(presetAt(3, 2 * MILKDROP_PRESETS + 1)).toBe(3 % MILKDROP_PRESETS);
  });
});
