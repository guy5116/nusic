import { describe, expect, it } from 'vitest';
import { Sinks } from './sink';

// Device lists as the engine's enumerateDevices() gives them: ids of `audiooutput` devices.
const BOTH = ['default', 'usb-dac'];
const DEFAULT_ONLY = ['default'];

/** What the engine does with main's `output.apply` (main.ts): switch when `target` says so. */
function apply(s: Sinks, want: string, ctxSinkId: string): string {
  const to = s.target(want, ctxSinkId);
  if (to === null) return ctxSinkId;
  s.switches += 1;
  return to;
}

describe('where the engine plays (ADR-243, ADR-594)', () => {
  it('switches to the default when the device it started on goes away', () => {
    const s = new Sinks('usb-dac');
    s.listed(BOTH);
    let sink = 'usb-dac';
    expect(apply(s, 'usb-dac', sink)).toBe('usb-dac');
    expect(s.switches).toBe(0); // already there: no call
    // Unplugged mid-song: the context is still on the gone device; main resolves to the default.
    s.listed(DEFAULT_ONLY);
    expect(s.actual(sink)).toBe('usb-dac');
    sink = apply(s, '', sink);
    expect(sink).toBe('');
    expect(s.switches).toBe(1);
    // Plugged back in: back to it.
    s.listed(BOTH);
    expect(apply(s, 'usb-dac', sink)).toBe('usb-dac');
  });

  it('makes no call when the device it started on was missing from the start', () => {
    // Chromium already plays on the default, though ctx.sinkId names the device.
    const s = new Sinks('usb-dac');
    s.listed(DEFAULT_ONLY);
    expect(s.actual('usb-dac')).toBe('');
    expect(apply(s, '', 'usb-dac')).toBe('usb-dac');
    expect(s.switches).toBe(0);
  });

  it('switches to the default when a device it switched to goes away', () => {
    const s = new Sinks('');
    s.listed(BOTH);
    let sink = apply(s, 'usb-dac', '');
    expect(sink).toBe('usb-dac');
    s.listed(DEFAULT_ONLY);
    sink = apply(s, '', sink);
    expect(sink).toBe('');
    expect(s.switches).toBe(2);
  });

  it('waits for a listing, and never switches to a device it doesn’t list', () => {
    const s = new Sinks('');
    expect(s.target('usb-dac', '')).toBeNull();
    s.listed(DEFAULT_ONLY);
    expect(s.target('usb-dac', '')).toBeNull();
    expect(s.target('', '')).toBeNull();
  });
});
