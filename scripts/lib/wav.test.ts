import { describe, expect, it } from 'vitest';
import { sine, wav } from './wav';

describe('wav', () => {
  it('writes a valid 16-bit PCM header and clamps samples', () => {
    const buf = wav(new Float32Array([2, -2, 0, 0.5]), 48000, 2);
    expect(buf.toString('latin1', 0, 4)).toBe('RIFF');
    expect(buf.readUInt32LE(4)).toBe(buf.length - 8);
    expect(buf.readUInt32LE(24)).toBe(48000);
    expect(buf.readUInt32LE(40)).toBe(8);
    expect(buf.readInt16LE(44)).toBe(32767);
    expect(buf.readInt16LE(46)).toBe(-32767);
  });

  it('generates whole sample frames per channel', () => {
    expect(sine(440, 1, 1000, 2).length).toBe(2000);
  });
});
