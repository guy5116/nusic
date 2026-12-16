import { mkdirSync, mkdtempSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { Roots } from './roots';
import { onNetworkMount } from './watch';

function setup(): { dir: string; roots: Roots } {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'nusic-roots-'))); // long name, as roots store it
  for (const d of ['music/rock', 'other', 'linked-target'])
    mkdirSync(join(dir, d), { recursive: true });
  writeFileSync(join(dir, 'file.txt'), 'x');
  symlinkSync(join(dir, 'music'), join(dir, 'music-link'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  return { dir, roots: new Roots(opened.value.sqlite) };
}

describe('library roots', () => {
  it('refuses folders that equal, nest in or contain another root, by realpath', async () => {
    const { dir, roots } = setup();
    expect((await roots.add(join(dir, 'music'), 'watched', 1)).ok).toBe(true);
    const code = async (p: string): Promise<string | undefined> => {
      const r = await roots.add(p, 'watched', 1);
      return r.ok ? undefined : r.error.code;
    };
    expect(await code(join(dir, 'music'))).toBe('ROOT_EXISTS');
    expect(await code(join(dir, 'music-link'))).toBe('ROOT_EXISTS');
    expect(await code(join(dir, 'music/rock'))).toBe('ROOT_OVERLAP');
    expect(await code(join(dir, 'music-link/rock'))).toBe('ROOT_OVERLAP');
    expect(await code(dir)).toBe('ROOT_OVERLAP');
    expect(await code(join(dir, 'missing'))).toBe('ROOT_UNREADABLE');
    expect(await code(join(dir, 'file.txt'))).toBe('ROOT_NOT_FOLDER');
    expect(await code(join(dir, 'other'))).toBeUndefined();
    expect(roots.active().map((r) => r.path)).toEqual([join(dir, 'music'), join(dir, 'other')]);
  });

  it('stores the realpath and frees the folder when removed', async () => {
    const { dir, roots } = setup();
    const r = await roots.add(join(dir, 'music-link'), 'managed', 1);
    expect(r.ok && r.value.path).toBe(join(dir, 'music'));
    if (!r.ok) return;
    expect(roots.remove(r.value.id, 2)).toBe(true);
    expect(roots.remove(r.value.id, 2)).toBe(false);
    expect((await roots.add(join(dir, 'music/rock'), 'watched', 3)).ok).toBe(true);
  });
});

describe('network mounts', () => {
  const mounts = [
    '/dev/nvme0n1p2 / ext4 rw 0 0',
    'nas:/export /mnt/nas nfs4 rw 0 0',
    '//server/music /mnt/smb\\040share cifs rw 0 0',
    'user@host: /home/me/remote fuse.sshfs rw 0 0',
    '/dev/sdb1 /mnt/nas/local ext4 rw 0 0',
  ].join('\n');

  it('finds the filesystem of the deepest mount point', () => {
    expect(onNetworkMount(mounts, '/home/me/Music')).toBe(false);
    expect(onNetworkMount(mounts, '/mnt/nas/Music')).toBe(true);
    expect(onNetworkMount(mounts, '/mnt/nas')).toBe(true);
    expect(onNetworkMount(mounts, '/mnt/nas/local/Music')).toBe(false);
    expect(onNetworkMount(mounts, '/mnt/smb share/x')).toBe(true);
    expect(onNetworkMount(mounts, '/home/me/remote/x')).toBe(true);
    expect(onNetworkMount(mounts, '/mnt/nasty')).toBe(false);
  });
});
