import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { classifyAddress, screenImportUrl, screenUrl } from './screen';

const code = (r: { ok: boolean; error?: { code: string } }): string | null =>
  r.ok ? null : (r.error?.code ?? null);

const octets = (a: number, b: number, c: number, d: number): number =>
  ((a << 24) >>> 0) + (b << 16) + (c << 8) + d;
const dotted = (n: number): string =>
  [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.');

/** An address inside base/bits, as an integer. */
const inRange = (base: string, bits: number): fc.Arbitrary<number> => {
  const [a = 0, b = 0, c = 0, d = 0] = base.split('.').map(Number);
  const start = octets(a, b, c, d);
  return fc.integer({ min: 0, max: 2 ** (32 - bits) - 1 }).map((off) => start + off);
};

const LOCAL: [string, number][] = [
  ['127.0.0.0', 8],
  ['10.0.0.0', 8],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
  ['100.64.0.0', 10],
  ['169.254.0.0', 16],
];
const NEVER: [string, number][] = [
  ['0.0.0.0', 8],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
];
const localV4 = fc.oneof(...LOCAL.map(([b, n]) => inRange(b, n)));
const neverV4 = fc.oneof(...NEVER.map(([b, n]) => inRange(b, n)));
const isBlocked = (n: number): boolean =>
  [...LOCAL, ...NEVER].some(([base, bits]) => {
    const [a = 0, b = 0, c = 0, d = 0] = base.split('.').map(Number);
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) >>> 0 === (octets(a, b, c, d) & mask) >>> 0;
  });
const publicV4 = fc.integer({ min: 0, max: 2 ** 32 - 1 }).filter((n) => !isBlocked(n));

/** Spellings of one IPv4 address that URL parsers and resolvers accept. */
const forms = (n: number): string[] => {
  const hi = ((n >>> 16) & 0xffff).toString(16);
  const lo = (n & 0xffff).toString(16);
  return [
    dotted(n),
    String(n), // decimal
    `0x${n.toString(16)}`, // hex
    dotted(n)
      .split('.')
      .map((o) => `0${Number(o).toString(8)}`)
      .join('.'), // octal
    `[::ffff:${dotted(n)}]`, // IPv4-mapped
    `[::ffff:${hi}:${lo}]`,
    `[64:ff9b::${hi}:${lo}]`, // NAT64
    `[::ffff:0:${hi}:${lo}]`, // IPv4-translated
    `[2002:${hi}:${lo}::1]`, // 6to4
  ];
};

describe('import URL screening: properties', () => {
  it('refuses every local IPv4 address in every spelling, and allows it with local sources on', () => {
    fc.assert(
      fc.property(localV4, fc.constantFrom('http', 'https'), (n, scheme) => {
        for (const host of forms(n)) {
          expect(code(screenUrl(`${scheme}://${host}/x`, false))).toBe('IMPORT_URL_LOCAL');
          expect(screenUrl(`${scheme}://${host}/x`, true).ok).toBe(true);
        }
      }),
    );
  });

  it('refuses unspecified, multicast and reserved addresses even with local sources on', () => {
    fc.assert(
      fc.property(neverV4, (n) => {
        for (const host of forms(n))
          expect(code(screenUrl(`http://${host}/`, true))).toBe('IMPORT_URL_LOCAL');
      }),
    );
  });

  it('accepts public addresses as "other"', () => {
    fc.assert(
      fc.property(publicV4, (n) => {
        const r = screenUrl(`https://${dotted(n)}/a`, false);
        expect(r.ok && r.value.source).toBe('other');
      }),
    );
  });

  it('never throws, and only ever accepts http(s) URLs without credentials', () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.string(), fc.webUrl({ withQueryParameters: true, withFragments: true })),
        (raw) => {
          const r = screenUrl(raw, false);
          if (r.ok) {
            const u = new URL(r.value.href);
            expect(['http:', 'https:']).toContain(u.protocol);
            expect(u.username + u.password).toBe('');
            expect(u.hostname).toBe(r.value.host);
          }
        },
      ),
    );
  });

  it('classifies only true subdomains as a known extractor', () => {
    const label = fc.stringMatching(/^[a-z0-9]([a-z0-9-]{0,20}[a-z0-9])?$/);
    fc.assert(
      fc.property(label, (l) => {
        const sub = screenUrl(`https://${l}.bandcamp.com/track/x`, false);
        expect(sub.ok && sub.value.source).toBe('bandcamp');
        const lookalike = screenUrl(`https://${l}bandcamp.com/track/x`, false);
        expect(lookalike.ok && lookalike.value.source).toBe('other');
      }),
    );
  });
});

describe('import URL screening: tricky forms', () => {
  it.each([
    ['http://2130706433/', 'IMPORT_URL_LOCAL'],
    ['http://0177.0.0.1/', 'IMPORT_URL_LOCAL'],
    ['http://0x7f.1/', 'IMPORT_URL_LOCAL'],
    ['http://0x7f000001/', 'IMPORT_URL_LOCAL'],
    ['http://127.1/', 'IMPORT_URL_LOCAL'],
    ['http://[::ffff:127.0.0.1]/', 'IMPORT_URL_LOCAL'],
    ['http://[::ffff:7f00:1]/', 'IMPORT_URL_LOCAL'],
    ['http://[::127.0.0.1]/', 'IMPORT_URL_LOCAL'],
    ['http://[::1]/', 'IMPORT_URL_LOCAL'],
    ['http://[::]/', 'IMPORT_URL_LOCAL'],
    ['http://0.0.0.0/', 'IMPORT_URL_LOCAL'],
    ['http://0/', 'IMPORT_URL_LOCAL'],
    ['http://169.254.169.254/latest/meta-data', 'IMPORT_URL_LOCAL'],
    ['http://[fe80::1]/', 'IMPORT_URL_LOCAL'],
    ['http://[fd12:3456::1]/', 'IMPORT_URL_LOCAL'],
    ['http://[fec0::1]/', 'IMPORT_URL_LOCAL'],
    ['http://[ff02::1]/', 'IMPORT_URL_LOCAL'],
    ['http://224.0.0.251/', 'IMPORT_URL_LOCAL'],
    ['http://255.255.255.255/', 'IMPORT_URL_LOCAL'],
    ['http://100.100.100.100/', 'IMPORT_URL_LOCAL'],
    ['http://[64:ff9b::a00:1]/', 'IMPORT_URL_LOCAL'],
    ['http://[2002:c0a8:101::]/', 'IMPORT_URL_LOCAL'],
    ['http://[::ffff:0:127.0.0.1]/', 'IMPORT_URL_LOCAL'],
    ['http://[64:ff9b:1::127.0.0.1]/', 'IMPORT_URL_LOCAL'],
    ['http://[64:ff9b:1:abcd::8.8.8.8]/', 'IMPORT_URL_LOCAL'],
    ['https://youtube.com@127.0.0.1/watch', 'IMPORT_URL_CREDENTIALS'],
    ['https://user:pass@youtube.com/watch', 'IMPORT_URL_CREDENTIALS'],
    ['https://127.0.0.1#@youtube.com/', 'IMPORT_URL_LOCAL'],
    ['https://127.0.0.1\\@youtube.com/', 'IMPORT_URL_LOCAL'],
    ['file:///etc/passwd', 'IMPORT_URL_SCHEME'],
    ['javascript:alert(1)', 'IMPORT_URL_SCHEME'],
    ['ftp://archive.org/x', 'IMPORT_URL_SCHEME'],
    ['ytsearch10:never mind', 'IMPORT_URL_SCHEME'],
    ['--exec=rm', 'IMPORT_URL_INVALID'],
    ['-o/etc/x', 'IMPORT_URL_INVALID'],
    ['http://0x1ffffffff/', 'IMPORT_URL_INVALID'],
    ['', 'IMPORT_URL_INVALID'],
    // Streaming services are metadata sources only (CLAUDE.md hard rules), never "Other".
    ['https://open.spotify.com/track/abc', 'IMPORT_URL_STREAMING'],
    ['https://music.apple.com/us/album/x/1', 'IMPORT_URL_STREAMING'],
    ['https://listen.tidal.com/album/1', 'IMPORT_URL_STREAMING'],
    ['https://www.deezer.com/track/1', 'IMPORT_URL_STREAMING'],
  ])('refuses %s', (raw, expected) => {
    expect(code(screenUrl(raw, false))).toBe(expected);
  });

  it.each([
    ['https://www.youtube.com/watch?v=abc', 'youtube', 'www.youtube.com'],
    ['  https://youtu.be/abc  ', 'youtube', 'youtu.be'],
    ['https://music.youtube.com/watch?v=abc', 'youtube-music', 'music.youtube.com'],
    ['HTTPS://WWW.YOUTUBE.COM/watch?v=abc', 'youtube', 'www.youtube.com'],
    ['https://ｙｏｕｔｕｂｅ.com/watch?v=abc', 'youtube', 'youtube.com'], // fullwidth folds to ASCII
    ['https://уoutube.com/watch?v=abc', 'other', 'xn--outube-vrf.com'], // Cyrillic у
    ['https://www.youtube.com./watch?v=abc', 'other', 'www.youtube.com.'],
    ['https://youtube.com.evil.example/watch', 'other', 'youtube.com.evil.example'],
    ['https://artist.bandcamp.com/album/x', 'bandcamp', 'artist.bandcamp.com'],
    ['http://archive.org/details/x', 'internet-archive', 'archive.org'],
    ['https://soundcloud.com/a/b', 'soundcloud', 'soundcloud.com'],
  ])('accepts %s as %s', (raw, source, host) => {
    const r = screenUrl(raw, false);
    expect(r.ok && { source: r.value.source, host: r.value.host }).toEqual({ source, host });
  });

  it('returns the normalized URL for the tool, not the raw string', () => {
    const r = screenUrl('https://YouTube.com/watch?v=a b', false);
    expect(r.ok && r.value.href).toBe('https://youtube.com/watch?v=a%20b');
  });

  it('classifies addresses', () => {
    expect(classifyAddress('8.8.8.8')).toBe('public');
    expect(classifyAddress('2001:4860:4860::8888')).toBe('public');
    expect(classifyAddress('fe80::1%eth0')).toBe('local');
    expect(classifyAddress('not-an-ip')).toBe('never');
  });
});

describe('import URL screening: resolving names', () => {
  const lookup = (map: Record<string, string[]>) => (host: string) =>
    host in map ? Promise.resolve(map[host] ?? []) : Promise.reject(new Error('ENOTFOUND'));

  it('refuses a name when any address it resolves to is local', async () => {
    const opts = {
      allowLocal: false,
      offline: false,
      lookup: lookup({
        'rebind.example': ['93.184.215.14', '192.168.1.1'],
        'localhost.': ['::1', '127.0.0.1'],
        'mapped.example': ['::ffff:10.0.0.1'],
        'ok.example': ['93.184.215.14', '2606:2800:21f:cb07:6820:80da:af6b:8b2c'],
      }),
    };
    expect(code(await screenImportUrl('https://rebind.example/a', opts))).toBe('IMPORT_URL_LOCAL');
    expect(code(await screenImportUrl('http://localhost./', opts))).toBe('IMPORT_URL_LOCAL');
    expect(code(await screenImportUrl('http://mapped.example/', opts))).toBe('IMPORT_URL_LOCAL');
    expect(code(await screenImportUrl('https://nowhere.example/', opts))).toBe(
      'IMPORT_URL_UNRESOLVED',
    );
    expect((await screenImportUrl('https://ok.example/a', opts)).ok).toBe(true);
    expect((await screenImportUrl('http://localhost./', { ...opts, allowLocal: true })).ok).toBe(
      true,
    );
  });

  it('gives up on a resolver that never answers', async () => {
    const r = await screenImportUrl('https://slow.example/', {
      allowLocal: false,
      offline: false,
      lookup: () => new Promise<string[]>(() => undefined),
      timeoutMs: 20,
    });
    expect(code(r)).toBe('IMPORT_URL_UNRESOLVED');
  });

  it('does not resolve when offline, and never resolves an address literal', async () => {
    let asked = 0;
    const counting = (): Promise<string[]> => {
      asked++;
      return Promise.resolve(['93.184.215.14']);
    };
    const offline = await screenImportUrl('https://www.youtube.com/watch?v=a', {
      allowLocal: false,
      offline: true,
      lookup: counting,
    });
    expect(code(offline)).toBe('NET_OFFLINE');
    const literal = await screenImportUrl('https://93.184.215.14/', {
      allowLocal: false,
      offline: false,
      lookup: counting,
    });
    expect(literal.ok).toBe(true);
    expect(asked).toBe(0);
  });
});
