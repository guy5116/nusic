// `npm run icons` (phase-7 §7.6, ADR-516): every icon file from the one source SVG,
// resources/brand/nusic.svg, drawn by Electron's own Chromium, so no new dependency:
//   resources/build/icons/NxN.png       Linux hicolor sizes (electron-builder installs them)
//   resources/build/icon.png            1024 px; electron-builder makes macOS's .icns from it
//   resources/build/icon.ico            Windows: BMP entries to 64 px, a PNG entry at 256
//   resources/build/symbolic/*.svg      the glyph alone in one color, for GNOME's symbolic icons
//   src/main/desktop/tray-mark.ts       the glyph as alpha masks, which main colors for the
//                                       panel without decoding an image (ADR-015, ADR-315)
// Run with Electron as the main process: `electron scripts/icons.ts` (Node's type stripping).
// Self-contained: an Electron main can't import the app's TypeScript.
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

const repo = join(import.meta.dirname, '..');
const SOURCE = join(repo, 'resources/brand/nusic.svg');
const BUILD = join(repo, 'resources/build');
export const LINUX_SIZES = [16, 24, 32, 48, 64, 128, 256, 512] as const;
export const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 256] as const;
export const TRAY_SIZES = [16, 22, 32, 44] as const;
/** The glyph's box in the source's units, with a little room round it. */
const GLYPH_BOX = '216 208 592 592';
/** GNOME's symbolic gray; the shell recolors it to the panel's text. */
const SYMBOLIC_FILL = '#2e3436';

/** The `<g id="mark">` group's shapes, without its fill. */
export function glyphOf(svg: string): string {
  const inner = /<g id="mark"[^>]*>([\s\S]*?)<\/g>/.exec(svg)?.[1];
  if (!inner) throw new Error('the source SVG has no <g id="mark">');
  return inner.trim();
}

export function symbolicSvg(svg: string, fill = SYMBOLIC_FILL): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${GLYPH_BOX}" width="16" height="16"><g fill="${fill}">${glyphOf(svg)}</g></svg>\n`;
}

/** A Windows .ico: 32-bit BMP entries (BGRA, bottom-up, empty AND mask), PNG from 256 px. */
export function ico(images: readonly { size: number; rgba?: Uint8Array; png?: Uint8Array }[]) {
  const bodies = images.map(({ size, rgba, png }) => {
    if (png) return Buffer.from(png);
    if (!rgba) throw new Error(`no pixels for ${String(size)} px`);
    const maskRow = Math.ceil(size / 32) * 4;
    const b = Buffer.alloc(40 + size * size * 4 + maskRow * size);
    b.writeUInt32LE(40, 0);
    b.writeInt32LE(size, 4);
    b.writeInt32LE(size * 2, 8); // the XOR bitmap and the AND mask
    b.writeUInt16LE(1, 12);
    b.writeUInt16LE(32, 14);
    b.writeUInt32LE(size * size * 4 + maskRow * size, 20);
    for (let y = 0; y < size; y++)
      for (let x = 0; x < size; x++) {
        const from = (y * size + x) * 4;
        const to = 40 + ((size - 1 - y) * size + x) * 4;
        b[to] = rgba[from + 2] ?? 0;
        b[to + 1] = rgba[from + 1] ?? 0;
        b[to + 2] = rgba[from] ?? 0;
        b[to + 3] = rgba[from + 3] ?? 0;
      }
    return b;
  });
  const head = Buffer.alloc(6 + 16 * images.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(images.length, 4);
  let offset = head.length;
  images.forEach(({ size }, i) => {
    const e = 6 + 16 * i;
    const body = bodies[i] ?? Buffer.alloc(0);
    head[e] = size >= 256 ? 0 : size;
    head[e + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, e + 4);
    head.writeUInt16LE(32, e + 6);
    head.writeUInt32LE(body.length, e + 8);
    head.writeUInt32LE(offset, e + 12);
    offset += body.length;
  });
  return Buffer.concat([head, ...bodies]);
}

export const sha256 = (b: Uint8Array | string): string =>
  createHash('sha256').update(b).digest('hex');

interface Drawn {
  png: string;
  rgba: string | null;
}

/** Draws `svg` at each size in a hidden window: PNG, and the RGBA pixels when asked. */
async function draw(
  jobs: readonly { svg: string; size: number; pixels: boolean; height?: number }[],
): Promise<Drawn[]> {
  const { BrowserWindow } = await import('electron');
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('about:blank');
  const script = `(async (jobs) => {
    const out = [];
    for (const { svg, size, pixels, height } of jobs) {
      const img = new Image();
      img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
      await img.decode();
      const c = document.createElement('canvas');
      c.width = size;
      c.height = height ?? size;
      const g = c.getContext('2d');
      g.drawImage(img, 0, 0, size, c.height);
      let rgba = null;
      if (pixels) {
        const d = g.getImageData(0, 0, size, size).data;
        let s = '';
        for (let i = 0; i < d.length; i++) s += String.fromCharCode(d[i]);
        rgba = btoa(s);
      }
      out.push({ png: c.toDataURL('image/png').slice('data:image/png;base64,'.length), rgba });
    }
    return out;
  })(${JSON.stringify(jobs)})`;
  const out = (await win.webContents.executeJavaScript(script)) as Drawn[];
  win.destroy();
  return out;
}

async function main(): Promise<void> {
  // constants.ts imports nothing, so Node's type stripping loads it as it is.
  const { APP_SLUG } = (await import(
    pathToFileURL(join(repo, 'src/shared/constants.ts')).href
  )) as { APP_SLUG: string };
  const svg = readFileSync(SOURCE, 'utf8');
  const white = symbolicSvg(svg, '#fff');
  const sizes = [...new Set([...LINUX_SIZES, ...ICO_SIZES, 1024])];
  const drawn = await draw([
    ...sizes.map((size) => ({ svg, size, pixels: size <= 64 })),
    ...TRAY_SIZES.map((size) => ({ svg: white, size, pixels: true })),
  ]);
  const app = new Map(sizes.map((s, i) => [s, drawn[i]]));
  const tray = TRAY_SIZES.map((s, i) => [s, drawn[sizes.length + i]] as const);
  const bytes = (b64: string | null | undefined) => Buffer.from(b64 ?? '', 'base64');

  mkdirSync(join(BUILD, 'icons'), { recursive: true });
  mkdirSync(join(BUILD, 'symbolic'), { recursive: true });
  for (const s of LINUX_SIZES)
    writeFileSync(join(BUILD, 'icons', `${String(s)}x${String(s)}.png`), bytes(app.get(s)?.png));
  writeFileSync(join(BUILD, 'icon.png'), bytes(app.get(1024)?.png));
  writeFileSync(
    join(BUILD, 'icon.ico'),
    ico(
      ICO_SIZES.map((size) =>
        size >= 256
          ? { size, png: bytes(app.get(size)?.png) }
          : { size, rgba: bytes(app.get(size)?.rgba) },
      ),
    ),
  );
  writeFileSync(join(BUILD, 'symbolic', `${APP_SLUG}-symbolic.svg`), symbolicSvg(svg));

  // The tray's masks: each pixel's alpha, row by row.
  const masks = tray.map(([size, d]) => {
    const rgba = bytes(d?.rgba);
    const alpha = Buffer.alloc(size * size);
    for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3] ?? 0;
    return `  ${String(size)}: '${alpha.toString('base64')}',`;
  });
  writeFileSync(
    join(repo, 'src/main/desktop/tray-mark.ts'),
    [
      '// Generated by `npm run icons` from resources/brand/nusic.svg (ADR-516); do not edit.',
      "// The app icon's glyph as alpha masks, size × size bytes each, base64: main colors them for",
      '// the panel and hands nativeImage raw pixels, never an image to decode (ADR-015, ADR-315).',
      `export const SOURCE_SHA256 = '${sha256(svg)}';`,
      '',
      'export const TRAY_MARK: Readonly<Record<number, string>> = {',
      ...masks,
      '};',
      '',
    ].join('\n'),
  );

  // A contact sheet of the small sizes, for `npm run shot`'s reviewer.
  const sheet = await draw([
    {
      svg: `<svg xmlns="http://www.w3.org/2000/svg" width="560" height="200">
        <rect width="280" height="200" fill="#f4efe6"/><rect x="280" width="280" height="200" fill="#1d1713"/>
        ${[16, 24, 32, 48, 64]
          .map(
            (s, i) =>
              `<image href="data:image/png;base64,${app.get(s)?.png ?? ''}" x="${String(20 + i * 50)}" y="20" width="${String(s)}" height="${String(s)}"/>` +
              `<image href="data:image/png;base64,${app.get(s)?.png ?? ''}" x="${String(300 + i * 50)}" y="20" width="${String(s)}" height="${String(s)}"/>`,
          )
          .join('')}
        ${tray
          .filter(([s]) => s <= 22)
          .map(([s], i) => {
            const mark = (fill: string, x: number) =>
              `<image href="data:image/svg+xml;charset=utf-8,${encodeURIComponent(symbolicSvg(svg, fill))}" x="${String(x)}" y="120" width="${String(s)}" height="${String(s)}"/>`;
            return mark('#000', 20 + i * 50) + mark('#fff', 300 + i * 50);
          })
          .join('')}
      </svg>`,
      size: 560,
      height: 200,
      pixels: false,
    },
  ]);
  mkdirSync(join(repo, '.artifacts/shots'), { recursive: true });
  writeFileSync(join(repo, '.artifacts/shots/icons.png'), bytes(sheet[0]?.png));
}

// Not awaited: Electron's ready event waits for the main module to finish loading.
if (process.type === 'browser')
  void import('electron').then(async ({ app }) => {
    app.disableHardwareAcceleration();
    // Each drawing closes its window; that is not the end of the run.
    app.on('window-all-closed', () => undefined);
    await app.whenReady();
    try {
      await main();
      app.exit(0);
    } catch (e) {
      console.error(e);
      app.exit(1);
    }
  });
