import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RootWatcher } from './watch';

type FakeWatcher = EventEmitter & { close: () => Promise<void> };
const watchers: FakeWatcher[] = [];
vi.mock('chokidar', () => ({
  watch: (): FakeWatcher => {
    const w = Object.assign(new EventEmitter(), { close: vi.fn(() => Promise.resolve()) });
    watchers.push(w);
    return w;
  },
}));

const folder = (): string => {
  const root = join(mkdtempSync(join(tmpdir(), 'nusic-watch-')), 'Music');
  mkdirSync(root);
  return root;
};

describe('RootWatcher', () => {
  it('falls back to periodic rescans when the watch limit is hit', async () => {
    const w = new RootWatcher(() => undefined);
    await w.sync([{ id: 1, path: folder() }]);
    expect(w.status(1)).toEqual({ mode: 'native' });
    const chokidar = watchers.at(-1);
    chokidar?.emit('error', Object.assign(new Error('limit'), { code: 'ENOSPC' }));
    expect(w.status(1)).toEqual({ mode: 'periodic', reason: 'limit' });
    expect(chokidar?.close).toHaveBeenCalled();
    w.close();
  });

  it('rescans a root that goes away, and again when it comes back', async () => {
    const root = folder();
    const onChange = vi.fn();
    const w = new RootWatcher(onChange, 10);
    await w.sync([{ id: 1, path: root }]);
    renameSync(root, `${root}-unplugged`);
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledTimes(1);
    });
    expect(w.status(1)).toEqual({ mode: 'off' });
    renameSync(`${root}-unplugged`, root);
    await vi.waitFor(() => {
      expect(onChange).toHaveBeenCalledTimes(2);
    });
    expect(w.status(1)).toEqual({ mode: 'native' });
    w.close();
  });
});
