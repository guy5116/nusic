// Importing a classic skin (ADR-496): bounded, checked as a zip without unpacking, copied into the
// app's folder under its hash, the last one replaced; the original is never needed again.
import {
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { makeZip } from './tools/zip.fixture';
import { hasSkin, importSkin, pruneSkins, SKIN_MAX_BYTES, skinFile } from './skins';

const base = mkdtempSync(join(tmpdir(), 'nusic-skins-'));
let n = 0;
function source(bytes: Buffer): string {
  const path = join(base, `in-${String(++n)}.wsz`);
  writeFileSync(path, bytes);
  return path;
}
const fresh = (): string => join(base, `skins-${String(++n)}`);
const skin = makeZip([
  { name: 'Green/MAIN.BMP', data: 'BM' },
  { name: 'Green/readme.txt', data: 'hi' },
]);

describe('importSkin', () => {
  it('copies a skin under its SHA-256 and replaces the last one', async () => {
    const dir = fresh();
    const from = source(skin);
    const r = await importSkin(from, dir);
    const id = createHash('sha256').update(skin).digest('hex');
    expect(r).toEqual({ ok: true, value: id });
    rmSync(from); // never read again
    expect(readFileSync(join(dir, `${id}.wsz`))).toEqual(skin);
    expect(skinFile(dir, id)).toBe(join(dir, `${id}.wsz`));

    const other = makeZip([{ name: 'main.bmp', data: 'BM2' }]);
    const r2 = await importSkin(source(other), dir);
    expect(r2.ok).toBe(true);
    // Both stay until the setting names the new one; then the old goes.
    expect(readdirSync(dir)).toHaveLength(2);
    const next = createHash('sha256').update(other).digest('hex');
    await pruneSkins(dir, next);
    expect(readdirSync(dir)).toEqual([`${next}.wsz`]);
  });

  it.each([
    ['not a zip', Buffer.from('MZ not a zip'), 'archive'],
    ['no main.bmp', makeZip([{ name: 'pledit.txt', data: '[Text]' }]), 'notSkin'],
    ['a zip-slip path', makeZip([{ name: '../main.bmp', data: 'BM' }]), 'archive'],
    ['a symlink', makeZip([{ name: 'main.bmp', data: '/etc/passwd', mode: 0o120777 }]), 'archive'],
    ['an encrypted entry', makeZip([{ name: 'main.bmp', data: 'BM', flags: 1 }]), 'archive'],
    [
      'too many entries',
      makeZip(Array.from({ length: 501 }, (_, i) => ({ name: `f${String(i)}.bmp` }))),
      'size',
    ],
    ['a bomb', makeZip([{ name: 'main.bmp', data: 'BM', usize: 65 * 1024 ** 2 }]), 'size'],
  ])('refuses %s, keeping nothing', async (_what, bytes, reason) => {
    const dir = fresh();
    const r = await importSkin(source(bytes), dir);
    expect(r.ok ? null : r.error.detail).toBe(reason);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('refuses a file over the cap without reading it, and what is not a file', async () => {
    const big = source(Buffer.alloc(SKIN_MAX_BYTES + 1));
    const r = await importSkin(big, fresh());
    expect(r.ok ? null : r.error.detail).toBe('size');
    const r2 = await importSkin(base, fresh());
    expect(r2.ok ? null : r2.error.detail).toBe('archive');
    if (process.platform === 'win32') return; // no /dev/zero, and links need privileges
    // A device (or a pipe) is refused before it is opened: opening a pipe would wait forever.
    const link = join(base, 'link.wsz');
    symlinkSync('/dev/zero', link);
    const r3 = await importSkin(link, fresh());
    expect(r3.ok ? null : r3.error.detail).toBe('archive');
  });

  it('knows whether the skin a setting names is there (ADR-543)', async () => {
    const dir = fresh();
    const r = await importSkin(source(skin), dir);
    if (!r.ok) throw new Error(r.error.code);
    expect(await hasSkin(dir, r.value)).toBe(true);
    expect(await hasSkin(dir, 'b'.repeat(64))).toBe(false);
    expect(await hasSkin(dir, '../x')).toBe(false);
  });

  it('names only skin IDs', () => {
    expect(skinFile('/s', '../../etc/passwd')).toBeNull();
    expect(skinFile('/s', 'A'.repeat(64))).toBeNull();
  });
});
