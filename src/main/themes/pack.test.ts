// `.nusictheme` import and export (phase-6 exit criterion: import rejects oversized packs,
// zip-slip paths, symlinks, disallowed file types, invalid schemas and any JavaScript).
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { makeZip, type ZipSpec } from '../tools/zip.fixture';
import type { ThemeFile } from '../../shared/theme/theme';
import { PACK_LIMITS, type PackProblem } from './pack';
import { createThemes, type Themes, type UserTheme } from './store';

/** The first 24 bytes of a PNG: signature and IHDR with this size. */
function png(width: number, height: number): Buffer {
  const b = Buffer.alloc(24);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  return b;
}

const theme = (extra: object = {}): string =>
  JSON.stringify({
    format: 1,
    name: 'Dusk',
    extends: 'nightshift',
    tokens: { '--accent': 'oklch(0.7 0.12 250)' },
    ...extra,
  });

// What real editors write, which none of the script checks may refuse.
const SVG =
  '<?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg" ' +
  'xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#" width="4" height="4">' +
  '<metadata><rdf:Description/></metadata>' +
  '<linearGradient id="g" gradientUnits="objectBoundingBox"/>' +
  '<rect id="r" font-family="x" fill="url(#g)" style="stroke: url( \'#g\' )"/>' +
  '<use href="#r"/><use xlink:href="#r"/></svg>';

// Main moves a deleted theme to the OS trash; here it goes.
const trash = (path: string): Promise<void> => rm(path, { recursive: true, force: true });

let base: string;
let themes: Themes;
let published: UserTheme[][];
beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'nusic-themes-'));
  published = [];
  themes = createThemes(join(base, 'themes'), (t) => published.push(t), trash);
  await themes.load();
});

let n = 0;
function pack(specs: ZipSpec[]): string {
  const file = join(base, `p${String(n++)}.nusictheme`);
  writeFileSync(file, makeZip(specs));
  return file;
}

const problem = (r: { ok: boolean; error?: { code: string; detail?: string } }) =>
  r.ok ? 'ok' : `${r.error?.code ?? ''}/${r.error?.detail ?? ''}`;

describe('importing a .nusictheme', () => {
  it('adds a valid pack under a fresh ID, keeping only the files the theme uses', async () => {
    const r = await themes.importPack(
      pack([
        {
          name: 'theme.json',
          data: theme({ assets: { background: 'bg.png', grain: 'grain.svg' }, css: 'custom.css' }),
        },
        { name: 'bg.png', data: png(1920, 1080) },
        { name: 'grain.svg', data: SVG },
        { name: 'custom.css', data: '[data-ui="sidebar"] { opacity: 0.9; }' },
        { name: 'unused.png', data: png(10, 10) }, // allowed, but nothing names it
      ]),
    );
    expect(r).toEqual({ ok: true, value: 'dusk' });
    const folder = join(base, 'themes', 'dusk');
    expect(readdirSync(folder).sort()).toEqual(['bg.png', 'custom.css', 'grain.svg', 'theme.json']);
    expect(themes.list().map((t) => t.id)).toEqual(['dusk']);
    expect(published.at(-1)?.[0]?.file.name).toBe('Dusk');
    // Its stylesheet goes to the windows with it (6.4).
    expect(themes.list()[0]?.css).toBe('[data-ui="sidebar"] { opacity: 0.9; }');
    expect(themes.asset('dusk', 'background')).toEqual({
      path: join(folder, 'bg.png'),
      root: folder,
    });
    expect(themes.asset('dusk', 'css')).toBeNull();
    // Nothing is left behind from the import.
    expect(readdirSync(join(base, 'themes'))).toEqual(['dusk']);
  });

  it('never takes a built-in theme’s ID, or one in use', async () => {
    const paper = pack([{ name: 'theme.json', data: theme({ name: 'Paper' }) }]);
    expect(await themes.importPack(paper)).toEqual({ ok: true, value: 'paper-2' });
    expect(await themes.importPack(paper)).toEqual({ ok: true, value: 'paper-3' });
    const odd = pack([{ name: 'theme.json', data: theme({ name: '  Café ☕ Noir!! ' }) }]);
    expect(await themes.importPack(odd)).toEqual({ ok: true, value: 'cafe-noir' });
    const con = pack([{ name: 'theme.json', data: theme({ name: 'CON' }) }]);
    expect(await themes.importPack(con)).toEqual({ ok: true, value: 'con-2' }); // a Windows device
  });

  it('refuses an oversized pack, too many entries, or too much once expanded', async () => {
    const big = join(base, 'big.nusictheme');
    writeFileSync(big, '');
    truncateSync(big, PACK_LIMITS.packBytes + 1);
    expect(problem(await themes.importPack(big))).toBe('THEME_PACK_INVALID/size');

    const many = Array.from({ length: PACK_LIMITS.entries }, (_, i) => ({
      name: `i${String(i)}.png`,
      data: png(1, 1),
    }));
    expect(
      problem(await themes.importPack(pack([{ name: 'theme.json', data: theme() }, ...many]))),
    ).toBe('THEME_PACK_INVALID/size');

    const bomb = pack([
      { name: 'theme.json', data: theme() },
      { name: 'a.png', data: png(1, 1), usize: PACK_LIMITS.expandedBytes + 1 },
    ]);
    expect(problem(await themes.importPack(bomb))).toBe('THEME_PACK_INVALID/size');
    // A body that inflates past what it declared stops early.
    const liar = pack([
      { name: 'theme.json', data: theme() },
      { name: 'a.png', data: Buffer.alloc(100_000), usize: 24 },
    ]);
    expect(problem(await themes.importPack(liar))).toBe('THEME_PACK_INVALID/archive');
  });

  it.each<[string, ZipSpec[], PackProblem]>([
    ['a parent-directory path', [{ name: '../theme.json', data: theme() }], 'path'],
    ['a nested traversal', [{ name: 'a/../../evil.png', data: png(1, 1) }], 'path'],
    ['an absolute path', [{ name: '/etc/theme.json', data: theme() }], 'path'],
    ['a drive letter', [{ name: 'C:/theme.json', data: theme() }], 'path'],
    ['a backslash path', [{ name: '..\\theme.json', data: theme() }], 'path'],
    ['a symlink', [{ name: 'bg.png', data: '/etc/passwd', mode: 0o120777 }], 'link'],
    ['a device file', [{ name: 'bg.png', mode: 0o020644 }], 'link'],
    ['JavaScript', [{ name: 'evil.js', data: 'alert(1)' }], 'type'],
    ['an HTML page', [{ name: 'page.html', data: '<script>' }], 'type'],
    ['a text file', [{ name: 'readme.txt', data: 'hi' }], 'type'],
    ['a GIF', [{ name: 'bg.gif', data: 'GIF89a' }], 'type'],
    ['a second JSON file', [{ name: 'other.json', data: '{}' }], 'type'],
    ['a folder', [{ name: 'images/', mode: 0o040755 }], 'type'],
    ['a file in a folder', [{ name: 'images/bg.png', data: png(1, 1) }], 'type'],
    ['an upper-case extension', [{ name: 'bg.PNG', data: png(1, 1) }], 'type'],
    ['no theme.json', [{ name: 'bg.png', data: png(1, 1) }], 'theme'],
    ['theme.json that is not JSON', [{ name: 'theme.json', data: '{ nope' }], 'theme'],
    ['an unknown key (a script)', [{ name: 'theme.json', data: theme({ script: 'x' }) }], 'theme'],
    [
      'an event handler key',
      [{ name: 'theme.json', data: theme({ onload: 'alert(1)' }) }],
      'theme',
    ],
    [
      'a url() value',
      [{ name: 'theme.json', data: theme({ tokens: { '--radius-1': 'url(evil.png)' } }) }],
      'theme',
    ],
    [
      'a declaration break',
      [{ name: 'theme.json', data: theme({ tokens: { '--radius-1': '1px; color: red' } }) }],
      'theme',
    ],
    [
      'a hex color',
      [{ name: 'theme.json', data: theme({ tokens: { '--accent': '#ff0000' } }) }],
      'theme',
    ],
    [
      'an unknown token',
      [{ name: 'theme.json', data: theme({ tokens: { '--x': '1' } }) }],
      'theme',
    ],
    ['a future format', [{ name: 'theme.json', data: theme({ format: 2 }) }], 'theme'],
    [
      'a missing asset',
      [{ name: 'theme.json', data: theme({ assets: { background: 'bg.png' } }) }],
      'theme',
    ],
    ['a missing stylesheet', [{ name: 'theme.json', data: theme({ css: 'custom.css' }) }], 'theme'],
    [
      'a script in an SVG',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.svg', data: '<svg><script>alert(1)</script></svg>' },
      ],
      'script',
    ],
    [
      'an SVG event handler',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.svg', data: '<svg onload="alert(1)"></svg>' },
      ],
      'script',
    ],
    [
      'an SVG javascript: link',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.svg', data: '<svg><a href="javascript:alert(1)"/></svg>' },
      ],
      'script',
    ],
    [
      'an SVG with embedded HTML',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.svg', data: '<svg><foreignObject><p/></foreignObject></svg>' },
      ],
      'script',
    ],
    [
      'a prefixed script element in an SVG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        {
          name: 'bg.svg',
          data: '<svg xmlns:s="http://www.w3.org/2000/svg"><s:script>alert(1)</s:script></svg>',
        },
      ],
      'script',
    ],
    [
      'XHTML in an SVG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        { name: 'bg.svg', data: '<svg><h:p xmlns:h="http://www.w3.org/1999/xhtml"/></svg>' },
      ],
      'script',
    ],
    [
      'a prefixed event handler in an SVG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        { name: 'bg.svg', data: '<svg xlink:onload="alert(1)"></svg>' },
      ],
      'script',
    ],
    [
      'a character reference in an SVG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        { name: 'bg.svg', data: '<svg><a href="jav&#x61;script:alert(1)"/></svg>' },
      ],
      'script',
    ],
    [
      'a vbscript: link in an SVG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        { name: 'bg.svg', data: '<svg><a href="vbscript:x"/></svg>' },
      ],
      'script',
    ],
    // An SVG that refers outside itself (ADR-548): remote, protocol-relative, data and file
    // references, by attribute, by CSS, and escaped.
    ...(
      [
        ['a remote <image> in an SVG', '<svg><image href="https://evil.example/t.png"/></svg>'],
        ['a protocol-relative <use>', '<svg><use xlink:href="//evil.example/s.svg#a"/></svg>'],
        ['an <image> of inline data', '<svg><image href="data:image/png;base64,AAAA"/></svg>'],
        ['a <use> of a file next to it', "<svg><use href='other.svg#a'/></svg>"],
        ['a spaced href', '<svg><image href = "http://evil.example/t.png"/></svg>'],
        ['a non-ASCII prefix', '<svg><image ñ:href="https://evil.example/t.png"/></svg>'],
        ['a non-ASCII script prefix', '<svg><ñ:script>alert(1)</ñ:script></svg>'],
        [
          'a stylesheet processing instruction',
          '<?xml-stylesheet href="https://evil.example/s.css"?><svg/>',
        ],
        [
          'a remote url() in a style',
          '<svg><rect style="fill:url(https://evil.example/f)"/></svg>',
        ],
        [
          'a remote url() in <style>',
          '<svg><style>rect{fill:url("//evil.example/f")}</style></svg>',
        ],
        [
          'an @import in <style>',
          '<svg><style>@import "https://evil.example/s.css";</style></svg>',
        ],
        [
          'image-set() in <style>',
          '<svg><style>a{b:image-set("https://e.example/x" 1x)}</style></svg>',
        ],
        [
          'an escaped url() in <style>',
          '<svg><style>rect{fill:u\\72l(https://e.example/f)}</style></svg>',
        ],
      ] as const
    ).map(([label, svg]): [string, ZipSpec[], PackProblem] => [
      label,
      [
        { name: 'theme.json', data: theme({ assets: { grain: 'grain.svg' } }) },
        { name: 'grain.svg', data: svg },
      ],
      'script',
    ]),
    [
      'an escaped @import in CSS',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '@\\69mport url("https://evil.example/x.css");' },
      ],
      'script',
    ],
    [
      'a GIF named as a PNG',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '' },
        {
          name: 'bg.png',
          data: Buffer.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 4, 0, 4, 0, 0, 0, 0]),
        },
      ],
      'image',
    ],
    [
      'CSS with a remote url() (6.4)',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: 'body { background: url(https://evil.example/t.png) }' },
      ],
      'script',
    ],
    [
      'CSS with @import',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: '@import url("https://evil.example/x.css");' },
      ],
      'script',
    ],
    [
      'CSS with javascript:',
      [
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: 'a { background: url("javascript:alert(1)") }' },
      ],
      'script',
    ],
    [
      'an image over 8192 px a side',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.png', data: png(PACK_LIMITS.imageSide + 1, 10) },
      ],
      'image',
    ],
    [
      'an image that is not one',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.webp', data: 'RIFF....not an image' },
      ],
      'image',
    ],
    [
      'an SVG with entities',
      [
        { name: 'theme.json', data: theme() },
        { name: 'bg.svg', data: '<!DOCTYPE svg [<!ENTITY a "aaaa">]><svg>&a;</svg>' },
      ],
      'image',
    ],
  ])('refuses %s', async (_label, specs, reason) => {
    const r = await themes.importPack(pack(specs));
    expect(problem(r)).toBe(`THEME_PACK_INVALID/${reason}`);
    if (!r.ok) expect(r.error.messageKey).toBe(`error.themePack.${reason}`);
    // Nothing was added, and the staging folder is gone.
    expect(themes.list()).toEqual([]);
    expect(readdirSync(join(base, 'themes'))).toEqual([]);
  });

  it('refuses a file that is not a zip', async () => {
    const junk = join(base, 'junk.nusictheme');
    writeFileSync(junk, 'not a zip');
    expect(problem(await themes.importPack(junk))).toBe('THEME_PACK_INVALID/archive');
  });
});

describe('saving, exporting and removing themes', () => {
  const file = {
    format: 1 as const,
    name: 'Mine',
    extends: 'paper',
    light: { tokens: { '--accent': 'oklch(0.5 0.15 250)' } },
  };

  it('saves a new theme, overwrites it by ID, and reloads it from disk', async () => {
    expect(await themes.save(null, file)).toEqual({ ok: true, value: 'mine' });
    expect(await themes.save('mine', { ...file, name: 'Mine, renamed' })).toEqual({
      ok: true,
      value: 'mine',
    });
    expect(problem(await themes.save('paper', file))).toBe('THEME_UNKNOWN/');
    expect(problem(await themes.save(null, { ...file, assets: { background: 'x.png' } }))).toBe(
      'THEME_FILES/',
    );
    const again = createThemes(join(base, 'themes'), () => undefined, trash);
    await again.load();
    expect(again.list()).toEqual([
      { id: 'mine', file: { ...file, name: 'Mine, renamed' }, css: null },
    ]);
  });

  it('skips broken theme folders and leftovers of an interrupted import', async () => {
    const dir = join(base, 'themes');
    mkdirSync(join(dir, 'broken'));
    writeFileSync(join(dir, 'broken', 'theme.json'), theme({ tokens: { '--x': '1' } }));
    mkdirSync(join(dir, '.import-abc'));
    mkdirSync(join(dir, 'Not An ID'));
    writeFileSync(join(dir, 'Not An ID', 'theme.json'), theme());
    const again = createThemes(dir, () => undefined, trash);
    await again.load();
    expect(again.list()).toEqual([]);
    expect(existsSync(join(dir, '.import-abc'))).toBe(false);

    // A new theme never lands in a folder that is there but wasn't loaded.
    mkdirSync(join(dir, 'Dusk'));
    const saved = await again.save(null, JSON.parse(theme()) as ThemeFile);
    expect(saved).toEqual({ ok: true, value: 'dusk-2' });
    const imported = await again.importPack(pack([{ name: 'theme.json', data: theme() }]));
    expect(imported).toEqual({ ok: true, value: 'dusk-3' });
    expect(readFileSync(join(dir, 'broken', 'theme.json'), 'utf8')).toContain('--x');
  });

  it('loads a theme without the stylesheet its folder now holds if the check refuses it', async () => {
    const dir = join(base, 'themes');
    for (const [id, css] of [
      ['plain', '[data-ui="app"] { letter-spacing: 0.01em }'],
      ['edited', '@import "https://evil.example/x.css";'],
    ] as const) {
      mkdirSync(join(dir, id), { recursive: true });
      writeFileSync(join(dir, id, 'theme.json'), theme({ name: id, css: 'custom.css' }));
      writeFileSync(join(dir, id, 'custom.css'), css);
    }
    const again = createThemes(dir, () => undefined, trash);
    await again.load();
    expect(
      again
        .list()
        .map((t) => [t.id, t.css])
        .sort(),
    ).toEqual([
      ['edited', null],
      ['plain', '[data-ui="app"] { letter-spacing: 0.01em }'],
    ]);
  });

  it('exports a pack that imports back as the same theme, assets and all', async () => {
    const imported = await themes.importPack(
      pack([
        { name: 'theme.json', data: theme({ assets: { background: 'bg.png' } }) },
        { name: 'bg.png', data: png(64, 64) },
      ]),
    );
    expect(imported.ok).toBe(true);
    const out = join(base, 'out.nusictheme');
    expect(await themes.exportPack('dusk', out)).toEqual({ ok: true, value: {} });
    expect(await themes.importPack(out)).toEqual({ ok: true, value: 'dusk-2' });
    expect(themes.get('dusk-2')).toEqual(themes.get('dusk'));
    expect(readdirSync(join(base, 'themes', 'dusk-2')).sort()).toEqual(['bg.png', 'theme.json']);
    // A built-in exports as its theme.json, a starting point for a theme of one's own.
    expect((await themes.exportPack('vapor', out)).ok).toBe(true);
    expect(await themes.importPack(out)).toEqual({ ok: true, value: 'vapor-2' });
    expect(problem(await themes.exportPack('nope', out))).toBe('THEME_UNKNOWN/');
  });

  it('removes only user themes', async () => {
    await themes.save(null, file);
    expect(await themes.remove('mine')).toEqual({ ok: true, value: {} });
    expect(existsSync(join(base, 'themes', 'mine'))).toBe(false);
    expect(problem(await themes.remove('nightshift'))).toBe('THEME_UNKNOWN/');
    expect(published.at(-1)).toEqual([]);
  });
});
