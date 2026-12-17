import { resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import config, { protocolNsh } from '../../electron-builder.config.mjs';
import { hostileDeepLinks, hostileUrls } from '../../tests/fixtures/hostile';
import { originAllows } from '../shared/commands';
import { APP_NAME, SCHEME_DEEPLINK } from '../shared/constants';
import {
  clipboardLink,
  parseArgv,
  parseDeepLink,
  raisesWindow,
  SafeLinkSchema,
  relaunchArgs,
  sentArgv,
  wantsSafeMode,
  wantsStatus,
} from './cli';

const link = 'https://music.youtube.com/watch?v=abc';
const deep = `nusic://import?url=${encodeURIComponent(link)}`;

describe('parseArgv', () => {
  it('maps known flags and ignores unknown tokens', () => {
    expect(
      parseArgv(['nusic', 'out/main/index.js', '--remote-debugging-port=0', '--toggle', '--next']),
    ).toEqual([
      { id: 'playback.toggle', args: {}, origin: 'cli' },
      { id: 'queue.next', args: {}, origin: 'cli' },
    ]);
  });

  it('maps --add, --play and --import, resolving the file against the working directory', () => {
    const cwd = resolve('/home/u/Music');
    expect(
      parseArgv(
        ['nusic', '--add', link, '--play', 'blue train', '--import', '../lists/road.m3u', '--prev'],
        cwd,
      ),
    ).toEqual([
      { id: 'import.openSheet', args: { url: link }, origin: 'cli' },
      { id: 'library.play', args: { query: 'blue train' }, origin: 'cli' },
      {
        id: 'import.chooseFile',
        args: { path: resolve(cwd, '../lists/road.m3u') },
        origin: 'cli',
      },
      { id: 'queue.previous', args: {}, origin: 'cli' },
    ]);
    // A flag without its value, and --add with a link that could pass for another.
    expect(parseArgv(['nusic', '--play'])).toEqual([]);
    for (const url of hostileUrls.filter((u) => !u.startsWith('http')))
      expect(parseArgv(['nusic', '--add', url])).toEqual([]);
  });

  it('runs only what the cli origin may (architecture.md §5)', () => {
    const actions = parseArgv(
      [
        'nusic',
        '--toggle',
        '--next',
        '--prev',
        '--show',
        '--add',
        link,
        '--play',
        'x',
        '--import',
        '/a.m3u',
      ],
      '/',
    );
    expect(actions).toHaveLength(7);
    for (const a of actions) expect(originAllows(a.origin, a.id), a.id).toBe(true);
  });

  it('dispatches only import.openSheet when a nusic:// URL is present, ignoring every other flag', () => {
    const actions = parseArgv([
      'nusic',
      '--toggle',
      '--add',
      'https://evil.example',
      '--status',
      deep,
      '--next',
      '--import',
      '/etc/passwd',
      '--inspect=9229',
    ]);
    expect(actions).toEqual([{ id: 'import.openSheet', args: { url: link }, origin: 'deeplink' }]);
  });

  it('treats everything after -- as data', () => {
    expect(parseArgv(['nusic', '--', '--toggle'])).toEqual([]);
    expect(parseArgv(['nusic', '--', '--import', '/etc/passwd'])).toEqual([]);
  });
});

describe('sentArgv', () => {
  it('takes the argv a second launch sent, and nothing else', () => {
    expect(sentArgv({ argv: ['nusic', '--play', 'blue'] })).toEqual(['nusic', '--play', 'blue']);
    for (const bad of [
      undefined,
      null,
      'nusic --next',
      { argv: [] },
      { argv: ['nusic', 7] },
      { argv: Array.from({ length: 300 }, () => '--next') },
      { argv: ['nusic', 'a'.repeat(40_000)] },
    ])
      expect(sentArgv(bad)).toBeNull();
  });
});

describe('wantsStatus', () => {
  it('is --status before --, and never with a deep link', () => {
    expect(wantsStatus(['nusic', '--status'])).toBe(true);
    expect(wantsStatus(['nusic', 'out/main/index.js', '--next', '--status'])).toBe(true);
    expect(wantsStatus(['--status'])).toBe(false); // the executable's own name
    expect(wantsStatus(['nusic', '--', '--status'])).toBe(false);
    expect(wantsStatus(['nusic', '--status', deep])).toBe(false);
    expect(parseArgv(['nusic', '--status'])).toEqual([]);
  });
});

describe('safe mode (phase-6 §6.4)', () => {
  it('is --safe-mode before --, and never with a deep link', () => {
    expect(wantsSafeMode(['nusic', '--safe-mode'])).toBe(true);
    expect(wantsSafeMode(['electron', 'out/main/index.js', '--safe-mode'])).toBe(true);
    expect(wantsSafeMode(['nusic', '--', '--safe-mode'])).toBe(false);
    expect(wantsSafeMode(['nusic', '--safe-mode', deep])).toBe(false);
    expect(parseArgv(['nusic', '--safe-mode'])).toEqual([]);
  });

  it('restarts with --safe-mode added before --, or with it taken out', () => {
    expect(relaunchArgs(['nusic'], true)).toEqual(['--safe-mode']);
    expect(relaunchArgs(['electron', 'out/main/index.js', '--', 'x'], true)).toEqual([
      'out/main/index.js',
      '--safe-mode',
      '--',
      'x',
    ]);
    expect(relaunchArgs(['nusic', '--safe-mode', '--next'], false)).toEqual(['--next']);
    // A deep link was handled already, and would make --safe-mode ignored.
    expect(relaunchArgs(['nusic', deep], true)).toEqual(['--safe-mode']);
    expect(wantsSafeMode(['nusic', ...relaunchArgs(['nusic', deep], true)])).toBe(true);
    expect(wantsSafeMode(['nusic', ...relaunchArgs(['nusic', '--safe-mode'], true)])).toBe(true);
  });
});

describe('raisesWindow', () => {
  it('is a plain second launch, never --status or a deep link, refused or not', () => {
    expect(raisesWindow(['nusic'])).toBe(true);
    expect(raisesWindow(['nusic', '--', '--status'])).toBe(true);
    expect(raisesWindow(['nusic', '--status'])).toBe(false);
    expect(raisesWindow(['nusic', deep])).toBe(false);
    expect(raisesWindow(['nusic', '--', 'nusic://playback.toggle'])).toBe(false);
  });
});

describe('parseDeepLink', () => {
  it('opens the import sheet with a link, or with none', () => {
    expect(parseDeepLink(deep)).toEqual([
      { id: 'import.openSheet', args: { url: link }, origin: 'deeplink' },
    ]);
    expect(parseDeepLink('NUSIC://IMPORT/')).toEqual([
      { id: 'import.openSheet', args: {}, origin: 'deeplink' },
    ]);
    expect(parseDeepLink(`nusic:import?url=${encodeURIComponent(link)}`)).toHaveLength(1);
  });

  it('never produces anything but import.openSheet with a safe link from hostile links', () => {
    for (const raw of hostileDeepLinks) {
      for (const action of parseDeepLink(raw)) {
        expect(action.id).toBe('import.openSheet');
        expect(action.origin).toBe('deeplink');
        if ('url' in action.args)
          expect(SafeLinkSchema.safeParse(action.args.url).success).toBe(true);
      }
    }
  });

  it('refuses other actions, paths, extra parts, oversized links and odd encodings', () => {
    const enc = encodeURIComponent;
    for (const raw of [
      'nusic://settings?reset=all',
      'nusic://playback.toggle',
      'nusic://downloads.start?url=https%3A%2F%2Fx.example%2F',
      'nusic://import/../../etc/passwd',
      'nusic://import/%2e%2e/%2e%2e/etc/passwd',
      'nusic://import/sub?url=https%3A%2F%2Fx.example%2F',
      'nusic:/../../etc/passwd',
      'nusic:///import',
      'nusic://user:pw@import?url=https%3A%2F%2Fx.example%2F',
      'nusic://import:80',
      'nusic://import#frag',
      `nusic://import?url=${enc(link)}&cmd=tools.install`,
      `nusic://import?url=${enc(link)}&url=${enc('https://x.example/')}`,
      `nusic://import?url=${'a'.repeat(10_000)}`,
      `nusic://import?url=${enc(`https://x.example/${'a'.repeat(5_000)}`)}`,
      `nusic://import?url=${enc('javascript:alert(1)')}`,
      `nusic://import?url=${enc('file:///etc/passwd')}`,
      `nusic://import?url=${enc('--exec=touch /tmp/pwned')}`,
      // Credentials make a link read as another site; bidi, control and invisible characters too.
      `nusic://import?url=${enc('https://music.youtube.com@evil.example/')}`,
      'nusic://import?url=https%3A%2F%2Fevil.example%2F%E2%80%AEmoc.ebutuoy',
      'nusic://import?url=https%3A%2F%2Fx.example%2F%00',
      'nusic://import?url=https%3A%2F%2Fx.example%2F%0Aline',
      'nusic://import?url=https%3A%2F%2Fx.example%2F%E2%80%8B',
      'nusic://import?url=https%3A%2F%2Fx.example%2F%20--inspect',
      'nusic://import?url=%ZZ',
      `nusic://import?url=${enc(link)}%C0`,
      'nusic://import?url=',
      'nusic://%69mport',
    ])
      expect(parseDeepLink(raw), raw).toEqual([]);
  });

  it('holds for any text after the scheme, or as the link (property)', () => {
    const only = (raw: string): void => {
      for (const a of parseDeepLink(raw)) {
        expect(a).toMatchObject({ id: 'import.openSheet', origin: 'deeplink' });
        const url = (a.args as { url?: unknown }).url;
        if (url !== undefined) expect(SafeLinkSchema.safeParse(url).success).toBe(true);
      }
    };
    const text = fc.string({ unit: 'binary', maxLength: 300 });
    fc.assert(
      fc.property(text, (rest) => {
        only(`nusic:${rest}`);
        only(`nusic://import?url=${rest}`);
        only(`nusic://import?url=${encodeURIComponent(`https://x.example/${rest}`)}`);
      }),
    );
  });
});

describe('clipboardLink', () => {
  it('offers one new, safe link, once', () => {
    expect(clipboardLink(` ${link}\n`, null)).toBe(link);
    expect(clipboardLink(link, link)).toBeNull();
    expect(clipboardLink(`${link} and more`, null)).toBeNull();
    expect(clipboardLink('file:///etc/passwd', null)).toBeNull();
    expect(clipboardLink('', null)).toBeNull();
  });
});

describe('the protocol handler as packaged (platform-notes.md)', () => {
  it('puts -- before the link on Linux and Windows, and removes it on uninstall', () => {
    expect(config.protocols).toEqual([{ name: APP_NAME, schemes: [SCHEME_DEEPLINK] }]);
    expect(config.linux?.executableArgs).toEqual(['--']);
    const key = `"Software\\Classes\\${SCHEME_DEEPLINK}`;
    expect(protocolNsh).toContain(`${key}" "URL Protocol" ""`);
    expect(protocolNsh).toContain(`${key}\\shell\\open\\command" "" \`"$appExe" -- "%1"\``);
    expect(protocolNsh).toContain(`!macro customUnInstall\r\n  DeleteRegKey SHELL_CONTEXT ${key}"`);
    expect(config.nsis?.include).toMatch(/^release\/(release|e2e)\/protocol\.nsh$/);
  });
});
