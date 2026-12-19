import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, renameSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { RootWatcher } from './watch';

type Ignored = (p: string, stats?: { isFile(): boolean }) => boolean;
type FakeWatcher = EventEmitter & { close: () => Promise<void>; ignored: Ignored };
const watchers: FakeWatcher[] = [];
vi.mock('chokidar', () => ({
  watch: (_: unknown, opts: { ignored: Ignored }): FakeWatcher => {
    const w = Object.assign(new EventEmitter(), {
      close: vi.fn(() => Promise.resolve()),
      ignored: opts.ignored,
    });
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

  it('wakes for audio files, .lrc lyrics and folder covers only, never for dot-folders', async () => {
    const root = folder();
    const w = new RootWatcher(() => undefined);
    await w.sync([{ id: 1, path: root }]);
    const ignored = watchers.at(-1)?.ignored;
    const file = { isFile: () => true };
    const cases = {
      'a.mp3': false,
      'a.LRC': false,
      'cover.jpg': false,
      'Folder.PNG': false,
      'back.jpg': true,
      'a.txt': true,
    };
    for (const [name, skip] of Object.entries(cases))
      expect(ignored?.(join(root, 'Album', name), file)).toBe(skip);
    expect(ignored?.(join(root, 'Album'))).toBe(false);
    expect(ignored?.(join(root, '.thumbs'))).toBe(true);
    w.close();
  });

  it('rescans a root that goes away, and again when it comes back', async () => {
    const root = folder();
    const onChange = vi.fn();
    const w = new RootWatcher(onChange, 10);
    await w.sync([{ id: 1, path: root }]);
    renameSync(root, `${root}-unplugged`);
    await vi.waitFor(
      () => {
        expect(onChange).toHaveBeenCalledTimes(1);
      },
      { timeout: 20_000, interval: 50 },
    );
    expect(w.status(1)).toEqual({ mode: 'off' });
    renameSync(`${root}-unplugged`, root);
    await vi.waitFor(
      () => {
        expect(onChange).toHaveBeenCalledTimes(2);
      },
      { timeout: 20_000, interval: 50 },
    );
    expect(w.status(1)).toEqual({ mode: 'native' });
    w.close();
  });

  it('library.watch: rescans on a timer, or watches nothing, and switches live (ADR-563)', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const root = { id: 1, path: folder() };
      const onChange = vi.fn();
      let wanted: 'watch' | 'rescan' | 'manual' = 'rescan';
      const w = new RootWatcher(onChange, 60 * 60_000, () => wanted);
      const before = watchers.length;
      await w.sync([root]);
      expect(w.status(1)).toEqual({ mode: 'periodic', reason: 'setting' });
      expect(watchers.length).toBe(before); // no file watches
      vi.advanceTimersByTime(15 * 60_000);
      expect(onChange).toHaveBeenCalledTimes(1);

      wanted = 'manual';
      await w.rewatch([root]);
      expect(w.status(1)).toEqual({ mode: 'off', reason: 'setting' });
      vi.advanceTimersByTime(45 * 60_000);
      expect(onChange).toHaveBeenCalledTimes(1); // the old timer went with the old mode
      expect(watchers.length).toBe(before);

      wanted = 'watch';
      await w.rewatch([root]);
      expect(w.status(1)).toEqual({ mode: 'native' });
      expect(watchers.length).toBe(before + 1);
      const chokidar = watchers.at(-1);
      wanted = 'manual';
      await w.rewatch([root]);
      expect(chokidar?.close).toHaveBeenCalled();
      w.close();
    } finally {
      vi.useRealTimers();
    }
  });
});
