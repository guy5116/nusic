import { describe, expect, it } from 'vitest';
import { albumRun, joinFor, type JoinSettings, type Playback } from './join';

const track = (album: Playback['album'], silence: Playback['silence'] = null): Playback => ({
  durationMs: 1000,
  approximateSeek: false,
  meta: null,
  gainDb: 0,
  album,
  silence,
});
const at = (disc: number, n: number, id = 1): Playback['album'] => ({ id, disc, track: n });
const off: JoinSettings = { crossfadeSeconds: 0, gapless: 'album', skipSilence: false };

describe('joins (ADR-220, ADR-224)', () => {
  it('a gapless run is the next track of one album, or the next disc’s first', () => {
    expect(albumRun(at(1, 3), at(1, 4))).toBe(true);
    expect(albumRun(at(1, 9), at(2, 1))).toBe(true);
    expect(albumRun(at(1, 3), at(1, 5))).toBe(false);
    expect(albumRun(at(1, 4), at(1, 3))).toBe(false);
    expect(albumRun(at(1, 3), at(1, 4, 2))).toBe(false);
    expect(albumRun(null, at(1, 1))).toBe(false);
  });

  it('crossfades only outside album runs, and `always` makes every other join gapless', () => {
    const xf = { ...off, crossfadeSeconds: 6, skipSilence: true };
    const silent = { startMs: 800, endMs: 900 };
    expect(joinFor(track(at(1, 1), silent), track(at(1, 2), silent), xf)).toEqual({
      join: 'gapless',
      fade: 0,
      outAt: null,
      inAt: 0,
    });
    expect(joinFor(track(at(1, 1), silent), track(null, silent), xf)).toEqual({
      join: 'crossfade',
      fade: 6,
      outAt: 0.9,
      inAt: 0.8,
    });
    expect(joinFor(track(null), track(null), off)).toMatchObject({ join: 'cut' });
    expect(joinFor(track(null), track(null), { ...off, gapless: 'always' })).toMatchObject({
      join: 'gapless',
    });
    // A crossfade wins over `always`.
    expect(joinFor(track(null), track(null), { ...xf, gapless: 'always' })).toMatchObject({
      join: 'crossfade',
    });
    // Sound that runs to the end has no trailing offset.
    expect(
      joinFor(track(null, { startMs: 0, endMs: null }), track(null), { ...off, skipSilence: true }),
    ).toEqual({ join: 'cut', fade: 0, outAt: null, inAt: 0 });
  });
});
