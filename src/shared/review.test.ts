// The review screen's score breakdown (phase-3 §3.3): "duration +2 s ✓", "art track ✓", "bracket
// says live ✗", read from what the matcher stored.
import { describe, expect, it } from 'vitest';
import { NO_EXPLAIN, reasons, type Explain } from './review';

describe('reasons', () => {
  it('reads each component the score used, then what it lost', () => {
    const e: Explain = {
      parts: [
        { c: 'title', value: 0.95, weight: 0.35, note: 'golden harbor' },
        { c: 'artist', value: 1, weight: 0.25, note: 'Kite Club' },
        { c: 'duration', value: 1, weight: 0.25, note: '+2' },
        { c: 'source', value: 1, weight: 0.1, note: 'art-track' },
        { c: 'album', value: 0.4, weight: 0.05, note: 'Dunes' },
      ],
      variants: [
        { marker: 'live', side: 'candidate' },
        { marker: 'acoustic', side: 'source' },
      ],
      rejected: null,
      corroborated: 'isrc',
      scripts: true,
      distrust: 0.1,
    };
    expect(reasons(e)).toEqual([
      { key: 'title', params: { pct: 95 }, mark: 'good' },
      { key: 'artist', params: { name: 'Kite Club' }, mark: 'good' },
      { key: 'duration', params: { delta: '+2' }, mark: 'good' },
      { key: 'artTrack', mark: 'good' },
      { key: 'album', params: { pct: 40 }, mark: 'bad' },
      { key: 'isrc', mark: 'good' },
      { key: 'scripts', mark: 'fair' },
      { key: 'variant', params: { marker: 'live' }, mark: 'bad' },
      { key: 'missing', params: { marker: 'acoustic' }, mark: 'bad' },
      { key: 'distrust', params: { pct: 10 }, mark: 'bad' },
    ]);
  });

  it('marks a length 8 s off as partly fitting, and over 20 s as a reject', () => {
    const at = (value: number, note: string, rejected: string | null = null) =>
      reasons({ ...NO_EXPLAIN, rejected, parts: [{ c: 'duration', value, weight: 1, note }] });
    expect(at(0.5, '+8')).toEqual([{ key: 'duration', params: { delta: '+8' }, mark: 'fair' }]);
    expect(at(0, '-31', 'duration').map((r) => [r.key, r.mark])).toEqual([
      ['duration', 'bad'],
      ['tooFar', 'bad'],
    ]);
    expect(reasons(NO_EXPLAIN)).toEqual([]);
  });
});
