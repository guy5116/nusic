import { describe, expect, it } from 'vitest';
import { coverCache } from './covers';

describe('the remote page’s covers (ADR-595)', () => {
  it('asks again after a failed fetch, and once for a cover that is there or isn’t', async () => {
    const asked: string[] = [];
    const answers: (number | 'offline')[] = [429, 'offline', 200, 404];
    const cover = coverCache((key) => {
      asked.push(key);
      const a = answers.shift() ?? 500;
      if (a === 'offline') return Promise.reject(new TypeError('Failed to fetch'));
      return Promise.resolve(new Response(a === 200 ? 'RIFF' : null, { status: a }));
    });
    // Rate limited while the page opened: no cover now, but not for the whole session.
    expect(await cover('a/64')).toBeNull();
    expect(await cover('a/64')).toBeNull(); // offline
    const url = await cover('a/64');
    expect(url).toMatch(/^blob:/);
    expect(await cover('a/64')).toBe(url);
    // A cover the library doesn't have isn't asked for again.
    expect(await cover('b/64')).toBeNull();
    expect(await cover('b/64')).toBeNull();
    expect(asked).toEqual(['a/64', 'a/64', 'a/64', 'b/64']);
  });
});
