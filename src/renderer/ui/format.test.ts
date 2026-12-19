import { describe, expect, it } from 'vitest';
import { formatDate, starCount, stars } from './format';

describe('stored numbers as text (ADR-593)', () => {
  it('draws a rating as stars, clamping one outside 0–5 instead of throwing', () => {
    expect(stars(0)).toBe('');
    expect(stars(3)).toBe('★★★☆☆');
    // A database row rated 6 made the Songs table throw on every launch: '☆'.repeat(-1).
    expect(stars(6)).toBe('★★★★★');
    expect(stars(-1)).toBe('');
    expect(stars(2 ** 31)).toBe('★★★★★');
    expect([starCount(6), starCount(-3), starCount(NaN), starCount(2.7)]).toEqual([5, 0, 0, 2]);
  });

  it('leaves a time outside what a Date holds blank', () => {
    const f = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' });
    expect(formatDate(f, Date.UTC(2026, 11, 19))).toBe('Dec 19, 2026');
    expect(() => f.format(9e15)).toThrow(RangeError);
    expect(formatDate(f, 9e15)).toBe('');
    expect(formatDate(f, -9e15)).toBe('');
    expect(formatDate(f, NaN)).toBe('');
  });
});
