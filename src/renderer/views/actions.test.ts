import { expect, it, vi } from 'vitest';

const dispatch = vi.fn(() => Promise.resolve({ ok: true, value: {} }));
vi.stubGlobal('window', {
  nusic: {
    on: () => () => undefined,
    commands: { dispatch },
    playlists: { list: () => Promise.resolve({ ok: false }) },
    settings: { getAll: () => Promise.resolve({ ok: false }) },
  },
});
const { decodeName, encodeName, parseTrackIds, playList } = await import('./actions');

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

it('plays a playlist without its rows whose track is gone (0)', () => {
  const source = { kind: 'playlist', name: 'P' } as const;
  playList(source, [5, 0, 6, 0, 7], 2);
  expect(dispatch).toHaveBeenLastCalledWith({
    id: 'queue.playContext',
    args: { source, trackIds: [5, 6, 7], index: 1 },
    origin: 'menu',
  });
  dispatch.mockClear();
  playList(source, [0, 0], 1);
  playList(source, [5, 0, 6], 1); // the unavailable row itself
  expect(dispatch).not.toHaveBeenCalled();
});
