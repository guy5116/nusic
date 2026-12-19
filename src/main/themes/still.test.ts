// Nothing a theme pack brings may move (security.md §8, ADR-551): animated pictures and a
// stylesheet that animates are refused on import.
import { existsSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { makeZip, type ZipSpec } from '../tools/zip.fixture';
import { readPack } from './pack';
import { moves } from './still';
import { createThemes } from './store';

/** A chunk: length, type, data and a CRC (not checked here). */
const chunk = (type: string, data: Buffer = Buffer.alloc(0)): Buffer => {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  return Buffer.concat([head, data, Buffer.alloc(4)]);
};
/** A 4×4 PNG; `extra` chunks go between its header and its image data. */
const png = (...extra: Buffer[]): Buffer => {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(4, 0);
  ihdr.writeUInt32BE(4, 4);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    ...extra,
    chunk('IDAT', Buffer.from('acTL in the pixels')),
    chunk('IEND'),
  ]);
};
/** A WebP of these RIFF chunks. */
const webp = (...chunks: [type: string, data: Buffer][]): Buffer => {
  const body = Buffer.concat(
    chunks.map(([type, data]) => {
      const head = Buffer.alloc(8);
      head.write(type, 0, 'latin1');
      head.writeUInt32LE(data.length, 4);
      return Buffer.concat([head, data, Buffer.alloc(data.length & 1)]);
    }),
  );
  const riff = Buffer.alloc(12);
  riff.write('RIFF', 0, 'latin1');
  riff.writeUInt32LE(body.length + 4, 4);
  riff.write('WEBP', 8, 'latin1');
  return Buffer.concat([riff, body]);
};
const svg = (inner: string): Buffer =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4">${inner}</svg>`);

describe('moves', () => {
  it('passes still pictures and a stylesheet that restyles', () => {
    expect(moves('bg.png', png(chunk('tEXt', Buffer.from('acTL'))))).toBe(false);
    expect(moves('bg.webp', webp(['VP8X', Buffer.alloc(10)], ['VP8 ', Buffer.alloc(11)]))).toBe(
      false,
    );
    expect(moves('grain.svg', svg('<rect fill="url(#g)"/><settings/>'))).toBe(false);
    expect(moves('grain.svg', svg('<!-- Drawn by hand -->&#169;<rect/>'))).toBe(false);
    expect(moves('bg.jpg', Buffer.from([0xff, 0xd8, 0xff]))).toBe(false);
    expect(moves('custom.css', Buffer.from('[data-ui="app"] { opacity: 0.9 }'))).toBe(false);
  });

  it('refuses animated PNG, WebP and SVG, and a stylesheet that animates', () => {
    expect(moves('bg.png', png(chunk('acTL', Buffer.alloc(8))))).toBe(true);
    const flagged = Buffer.alloc(10);
    flagged[0] = 0x02;
    expect(moves('bg.webp', webp(['VP8X', flagged]))).toBe(true);
    expect(moves('bg.webp', webp(['VP8X', Buffer.alloc(10)], ['ANIM', Buffer.alloc(6)]))).toBe(
      true,
    );
    expect(moves('bg.webp', webp(['ICCP', Buffer.alloc(3)], ['ANMF', Buffer.alloc(16)]))).toBe(
      true,
    );
    for (const inner of [
      '<rect><animate attributeName="opacity" dur="0.1s" repeatCount="indefinite"/></rect>',
      '<s:set attributeName="fill" to="white"/>',
      '<animateTransform attributeName="transform"/>',
      '<style>rect { animation: x 1s infinite }</style>',
      '<image href="data:image/gif;base64,R0lGODlh"/>',
      // Spelled so a plain search misses it, as the reviewer found (ADR-551).
      '<style>@\\6b eyframes s{} rect{anim\\61tion:s 100ms infinite}</style>',
      '<style>rect{anim&#97;tion:s 100ms infinite}</style>',
      '<rect style="anim&#x61;tion:s 100ms infinite"/>',
      '<style>rect{anim<!-- -->ation:s 100ms infinite}</style>',
      '<style>rect{anim<![CDATA[ation]]>:s 100ms infinite}</style>',
    ])
      expect(moves('grain.svg', svg(inner)), inner).toBe(true);
    expect(moves('custom.css', Buffer.from('@keyframes x {} a { animation: x 1ms }'))).toBe(true);
  });

  it('keeps a pack that moves out of the themes, saying why', async () => {
    const base = mkdtempSync(join(tmpdir(), 'nusic-still-'));
    const themes = createThemes(
      join(base, 'themes'),
      () => undefined,
      (p) => rm(p, { recursive: true, force: true }),
    );
    await themes.load();
    const pack = (files: ZipSpec[]): string => {
      const file = join(base, `${String(readdirSync(base).length)}.nusictheme`);
      writeFileSync(file, makeZip(files));
      return file;
    };
    const theme = (extra: object): string =>
      JSON.stringify({ format: 1, name: 'Strobe', extends: 'nightshift', ...extra });
    const strobe =
      '@keyframes s { 50% { filter: invert(1) } } body { animation: s 100ms infinite }';
    const css = await themes.importPack(
      pack([
        { name: 'theme.json', data: theme({ css: 'custom.css' }) },
        { name: 'custom.css', data: strobe },
      ]),
    );
    expect(css).toMatchObject({
      ok: false,
      error: { code: 'THEME_PACK_INVALID', detail: 'motion' },
    });
    const image = await themes.importPack(
      pack([
        { name: 'theme.json', data: theme({ assets: { background: 'bg.png' } }) },
        { name: 'bg.png', data: png(chunk('acTL', Buffer.alloc(8))) },
      ]),
    );
    expect(image).toMatchObject({ ok: false, error: { detail: 'motion' } });
    expect(themes.list()).toEqual([]);
    expect(readdirSync(join(base, 'themes'))).toEqual([]);
    // A still one comes in.
    const still = await themes.importPack(
      pack([
        { name: 'theme.json', data: theme({ assets: { background: 'bg.png' } }) },
        { name: 'bg.png', data: png() },
      ]),
    );
    expect(still).toMatchObject({ ok: true });
    expect(existsSync(join(base, 'themes', 'strobe', 'bg.png'))).toBe(true);
    await rm(base, { recursive: true, force: true });
  });

  it('is checked by readPack itself, so packs restored from a backup are checked too', async () => {
    const base = mkdtempSync(join(tmpdir(), 'nusic-still-'));
    const archive = join(base, 'strobe.nusictheme');
    writeFileSync(
      archive,
      makeZip([
        {
          name: 'theme.json',
          data: JSON.stringify({
            format: 1,
            name: 'Strobe',
            extends: 'nightshift',
            css: 'custom.css',
          }),
        },
        {
          name: 'custom.css',
          data: '@keyframes s { 50% { opacity: 0 } } body { animation: s 0.1s infinite }',
        },
      ]),
    );
    const dest = join(base, 'out');
    const r = await readPack(archive, dest);
    expect(r).toMatchObject({ ok: false, error: { code: 'THEME_PACK_INVALID', detail: 'motion' } });
    await rm(base, { recursive: true, force: true });
  });
});
