import { expect, it, vi } from 'vitest';

vi.stubGlobal('window', { nusic: { on: () => () => undefined } });
const { decodeName, encodeName, parseTrackIds } = await import('./actions');

it('carries any genre name through a route segment', () => {
  for (const name of ['Jazz', 'Hip-Hop/Rap', 'Musique électronique', '演歌', '?', '']) {
    const code = encodeName(name);
    expect(code).toMatch(/^[A-Za-z0-9_-]*$/);
    expect(decodeName(code)).toBe(name);
  }
  expect(decodeName('%%%')).toBeNull();
  expect(decodeName('_w')).toBeNull(); // not UTF-8
});

it('reads only positive integer IDs from a dropped item', () => {
  expect(parseTrackIds('[1, 2, 3]')).toEqual([1, 2, 3]);
  expect(parseTrackIds('[1, -2, 2.5, "3", null, 4]')).toEqual([1, 4]);
  expect(parseTrackIds('{"a": 1}')).toEqual([]);
  expect(parseTrackIds('not json')).toEqual([]);
});
