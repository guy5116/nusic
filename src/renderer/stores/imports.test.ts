import { expect, it, vi } from 'vitest';

const dispatch = vi.fn(() =>
  Promise.resolve({ ok: false, error: { code: 'DECLINED', messageKey: 'error.import.declined' } }),
);
vi.stubGlobal('window', { nusic: { on: () => () => undefined, commands: { dispatch } } });
const { addLinks, linksIn, lookUp, useImports } = await import('./imports');

it('finds each link in dropped text once, without the sentence around it', () => {
  expect(
    linksIn(
      'See https://archive.org/details/a, then (https://archive.org/details/b). Again: https://archive.org/details/a! ftp://x.org/y',
    ),
  ).toEqual(['https://archive.org/details/a', 'https://archive.org/details/b']);
  expect(linksIn('nothing here')).toEqual([]);
});

it('adds only new links; a dropped one is looked up as dropped, and "no" leaves it waiting', async () => {
  expect(addLinks(['https://a.org/1', ' https://a.org/1 '], 'dropped')).toEqual([
    'https://a.org/1',
  ]);
  expect(addLinks(['https://a.org/1'], 'typed')).toEqual([]);
  expect(await lookUp('https://a.org/1')).toBe('DECLINED');
  expect(dispatch).toHaveBeenCalledWith({
    id: 'import.lookUp',
    args: { url: 'https://a.org/1', dropped: true },
    origin: 'menu',
  });
  expect(useImports.getState().cards.map((c) => [c.link, c.state, c.from])).toEqual([
    ['https://a.org/1', 'waiting', 'dropped'],
  ]);
});
