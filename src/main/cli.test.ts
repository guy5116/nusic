import { describe, expect, it } from 'vitest';
import { hostileDeepLinks } from '../../tests/fixtures/hostile';
import { parseArgv, parseDeepLink } from './cli';

describe('parseArgv', () => {
  it('maps known flags and ignores unknown tokens', () => {
    expect(
      parseArgv(['nusic', 'out/main/index.js', '--remote-debugging-port=0', '--toggle', '--next']),
    ).toEqual([
      { id: 'playback.toggle', args: {}, origin: 'cli' },
      { id: 'queue.next', args: {}, origin: 'cli' },
    ]);
  });

  it('dispatches only import.openSheet when a nusic:// URL is present, ignoring every other flag', () => {
    const actions = parseArgv([
      'nusic',
      '--toggle',
      '--add',
      'https://evil.example',
      'nusic://import?url=https%3A%2F%2Fmusic.youtube.com%2Fwatch%3Fv%3Dabc',
      '--next',
      '--inspect=9229',
    ]);
    expect(actions).toEqual([
      {
        id: 'import.openSheet',
        args: { url: 'https://music.youtube.com/watch?v=abc' },
        origin: 'deeplink',
      },
    ]);
  });

  it('treats everything after -- as data', () => {
    expect(parseArgv(['nusic', '--', '--toggle'])).toEqual([]);
  });
});

describe('parseDeepLink', () => {
  it('never produces anything but import.openSheet from hostile links', () => {
    for (const link of hostileDeepLinks) {
      for (const action of parseDeepLink(link)) {
        expect(action.id).toBe('import.openSheet');
        expect(action.origin).toBe('deeplink');
      }
    }
  });

  it('refuses other actions and oversized links', () => {
    expect(parseDeepLink('nusic://settings?reset=all')).toEqual([]);
    expect(parseDeepLink(`nusic://import?url=${'a'.repeat(10_000)}`)).toEqual([]);
  });
});
