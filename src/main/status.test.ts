import { describe, expect, it } from 'vitest';
import { statusLine, statusWriter, type StatusFile } from './status';

const song = { trackId: 7, title: 'Song', artist: 'Band', duration: 200 };

describe('statusLine', () => {
  it('moves a playing position with the clock, up to the length', () => {
    const file = { ...song, playing: true, position: 10, at: 1_000 };
    expect(JSON.parse(statusLine(true, file, 3_500))).toEqual({
      running: true,
      state: 'playing',
      trackId: 7,
      title: 'Song',
      artist: 'Band',
      position: 12.5,
      duration: 200,
    });
    expect(JSON.parse(statusLine(true, file, 10_000_000))).toMatchObject({ position: 200 });
    expect(JSON.parse(statusLine(true, { ...file, playing: false }, 99_000))).toMatchObject({
      state: 'paused',
      position: 10,
    });
  });

  it('says stopped when nothing runs, nothing plays, or the file is missing or bad', () => {
    const file = { ...song, playing: true, position: 1, at: 0 };
    expect(JSON.parse(statusLine(false, file, 0))).toEqual({ running: false, state: 'stopped' });
    for (const bad of [null, undefined, 'x', { ...file, trackId: null }, { ...file, at: 'now' }])
      expect(JSON.parse(statusLine(true, bad, 0))).toEqual({ running: true, state: 'stopped' });
  });
});

describe('statusWriter', () => {
  it('writes on changes and seeks, not while a track simply plays on', () => {
    const written: StatusFile[] = [];
    const update = statusWriter((s) => written.push(s));
    const at = (position: number, playing = true) => ({ ...song, playing, position });
    update(at(0), 0);
    update(at(5), 5_000); // played on
    update(at(10.5), 10_000);
    expect(written).toHaveLength(1);
    update(at(60), 11_000); // a seek
    update(at(61, false), 12_000); // paused
    update(at(61, false), 30_000);
    update({ ...at(61, false), title: 'Renamed' }, 31_000);
    expect(written.map((w) => [w.position, w.playing, w.title, w.at])).toEqual([
      [0, true, 'Song', 0],
      [60, true, 'Song', 11_000],
      [61, false, 'Song', 12_000],
      [61, false, 'Renamed', 31_000],
    ]);
  });
});
