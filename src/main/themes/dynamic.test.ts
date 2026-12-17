// Dynamic color in main (phase-6 §6.3): a cover's palette is asked of the tasks window once, and
// the desktop palette file is re-read when it changes, keeping its last colors through a bad write.
import { mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SwatchResult } from '../../shared/covers';
import { formatOklch, parseHex } from '../../shared/theme/color';
import type { DesktopPalette } from '../../shared/theme/desktop';
import { createCoverPalettes, createDesktopPalette, type DesktopPaletteSync } from './dynamic';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });
const hash = 'a'.repeat(64);
const swatch = { l: 0.6, c: 0.2, h: 30, weight: 1 };

describe('cover palettes', () => {
  it('ask the tasks window once per cover, with its 64 px thumbnail', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-palettes-'));
    writeFileSync(join(dir, `${hash}.64.webp`), 'thumb');
    const extract = vi.fn((_bytes: Uint8Array): Promise<SwatchResult> =>
      Promise.resolve({ id: 'x', ok: true, swatches: [swatch] }),
    );
    const palette = createCoverPalettes(dir, extract);
    expect(await palette(hash)).toEqual([swatch]);
    expect(await palette(hash)).toEqual([swatch]);
    expect(extract).toHaveBeenCalledTimes(1);
    expect(Buffer.from(extract.mock.calls[0]?.[0] ?? []).toString()).toBe('thumb');
  });

  it('ask again for a cover with no thumbnail yet, but not for one that failed', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-palettes-'));
    const extract = vi.fn((_bytes: Uint8Array): Promise<SwatchResult> =>
      Promise.resolve({ id: 'x', ok: false, reason: 'crashed' }),
    );
    const palette = createCoverPalettes(dir, extract);
    expect(await palette(hash)).toBeNull();
    expect(extract).not.toHaveBeenCalled();
    writeFileSync(join(dir, `${hash}.64.webp`), 'thumb');
    expect(await palette(hash)).toBeNull();
    expect(await palette(hash)).toBeNull();
    expect(extract).toHaveBeenCalledTimes(1);
  });
});

describe('the desktop palette file', () => {
  let sync: DesktopPaletteSync | undefined;
  afterEach(async () => {
    await sync?.close();
  });
  const pywal = (bg: string): string =>
    JSON.stringify({
      special: { background: bg, foreground: '#c5c8c6' },
      colors: { color4: '#81a2be' },
    });
  const oklch = (h: string): string => formatOklch(parseHex(h) ?? { l: 0, c: 0, h: 0, alpha: 1 });

  it('is read when chosen and again on every change, under a second', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-desktop-'));
    const file = join(dir, 'colors.json');
    writeFileSync(file, pywal('#1d1f21'));
    const seen: DesktopPalette[] = [];
    sync = createDesktopPalette((v) => seen.push(v));
    const first = await sync.watch(file);
    expect(first).toEqual({
      name: 'colors.json',
      colors: expect.objectContaining({ 'special.background': oklch('#1d1f21') }) as unknown,
      problem: null,
    });
    // Rewritten in place, then replaced by a rename (how editors and pywal write).
    const t0 = Date.now();
    writeFileSync(file, pywal('#2e3440'));
    await waitFor(() => {
      expect(sync?.view().colors['special.background']).toBe(oklch('#2e3440'));
    });
    expect(Date.now() - t0).toBeLessThan(1000);
    writeFileSync(join(dir, 'next.json'), pywal('#fafafa'));
    renameSync(join(dir, 'next.json'), file);
    await waitFor(() => {
      expect(sync?.view().colors['special.background']).toBe(oklch('#fafafa'));
    });
    // A half-written file keeps the last colors and says why.
    writeFileSync(file, '{ "special": ');
    await waitFor(() => {
      expect(sync?.view().problem).toBe('format');
    });
    expect(sync.view().colors['special.background']).toBe(oklch('#fafafa'));
    expect(seen.length).toBeGreaterThanOrEqual(4);
  });

  it('says so when the file is too big or missing, and forgets it when stopped', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-desktop-'));
    const big = join(dir, 'big.json');
    writeFileSync(big, ' '.repeat(300 * 1024));
    sync = createDesktopPalette(() => undefined);
    expect((await sync.watch(big)).problem).toBe('size');
    expect((await sync.watch(join(dir, 'gone.json'))).problem).toBe('unreadable');
    // Not a regular file: refused before it is opened.
    expect((await sync.watch(dir)).problem).toBe('unreadable');
    expect(await sync.watch(null)).toEqual({ name: null, colors: {}, problem: null });
  });

  it("doesn't show a file's colors for another file of the same name", async () => {
    const one = mkdtempSync(join(tmpdir(), 'nusic-desktop-'));
    const two = mkdtempSync(join(tmpdir(), 'nusic-desktop-'));
    writeFileSync(join(one, 'colors.json'), pywal('#1d1f21'));
    writeFileSync(join(two, 'colors.json'), '{');
    sync = createDesktopPalette(() => undefined);
    expect(Object.keys((await sync.watch(join(one, 'colors.json'))).colors)).not.toHaveLength(0);
    expect(await sync.watch(join(two, 'colors.json'))).toEqual({
      name: 'colors.json',
      colors: {},
      problem: 'format',
    });
  });
});
