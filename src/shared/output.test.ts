import { describe, expect, it } from 'vitest';
import { resolveOutput, type OutputDevice } from './output';

// What Chromium lists on Linux (PipeWire): a default that names no device.
const linux: OutputDevice[] = [
  { id: 'default', label: 'Default', group: 'default' },
  { id: 'hdmi', label: 'HDMI Audio', group: 'g1' },
  { id: 'phones', label: 'Headset', group: 'g2' },
];
// And on Windows: the default and communications entries share a device's group.
const windows: OutputDevice[] = [
  { id: 'default', label: 'Default - Speakers (Realtek Audio)', group: 'g1' },
  { id: 'communications', label: 'Communications - Speakers (Realtek Audio)', group: 'g1' },
  { id: 'spk', label: 'Speakers (Realtek Audio)', group: 'g1' },
  { id: 'usb', label: 'USB DAC', group: 'g2' },
];

describe('resolveOutput (ADR-243)', () => {
  it('plays on the chosen device, under its own profile', () => {
    expect(resolveOutput({ id: 'phones', label: 'Headset' }, linux)).toEqual({
      sinkId: 'phones',
      key: 'phones',
      label: 'Headset',
      missing: false,
      coarse: false,
    });
  });

  it('finds a device by its label when its id changed, if only one has that label', () => {
    expect(resolveOutput({ id: 'old', label: 'Headset' }, linux).sinkId).toBe('phones');
    const twins = [...linux, { id: 'phones2', label: 'Headset', group: 'g3' }];
    expect(resolveOutput({ id: 'old', label: 'Headset' }, twins)).toMatchObject({
      sinkId: '',
      missing: true,
    });
  });

  it('falls back to the system default while the chosen device is away', () => {
    expect(resolveOutput({ id: 'gone', label: 'Gone' }, linux)).toEqual({
      sinkId: '',
      key: 'default',
      label: 'Default',
      missing: true,
      coarse: true,
    });
  });

  it('keys the system default on the device behind it where Chromium says which (Windows)', () => {
    expect(resolveOutput(null, windows)).toEqual({
      sinkId: '',
      key: 'spk',
      label: 'Speakers (Realtek Audio)',
      missing: false,
      coarse: false,
    });
  });

  it('keys the system default as a whole where it can’t tell (Linux, no devices)', () => {
    expect(resolveOutput(null, linux)).toMatchObject({ sinkId: '', key: 'default', coarse: true });
    expect(resolveOutput(null, [])).toEqual({
      sinkId: '',
      key: 'default',
      label: '',
      missing: false,
      coarse: true,
    });
  });

  it('never takes a system entry for a chosen device', () => {
    expect(resolveOutput({ id: 'default', label: 'Default' }, linux)).toMatchObject({
      missing: true,
    });
  });
});
