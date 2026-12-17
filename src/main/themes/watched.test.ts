// The user's stylesheet (phase-6 §6.4): read when chosen and on every change, checked, and a
// refused or unreadable write keeps the last text that passed.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { UserCss } from '../../shared/theme/css';
import { createUserCss, type WatchedFile } from './watched';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });

describe('the user stylesheet', () => {
  let css: WatchedFile<UserCss> | undefined;
  afterEach(async () => {
    await css?.close();
  });

  it('reloads live, refuses what the check refuses, and keeps the last good text', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-user-css-'));
    const file = join(dir, 'mine.css');
    writeFileSync(file, 'a { color: red }');
    const seen: UserCss[] = [];
    css = createUserCss((v) => seen.push(v));
    expect(await css.watch(file)).toEqual({
      name: 'mine.css',
      css: 'a { color: red }',
      problem: null,
    });

    writeFileSync(file, 'a { color: blue }');
    await waitFor(() => {
      expect(css?.view().css).toBe('a { color: blue }');
    });
    writeFileSync(file, '@import "https://evil.example/x.css"; a { color: green }');
    await waitFor(() => {
      expect(css?.view().problem).toBe('import');
    });
    expect(css.view().css).toBe('a { color: blue }');
    writeFileSync(file, 'a { background: url(https://evil.example/t.png) }');
    await waitFor(() => {
      expect(css?.view().problem).toBe('url');
    });
    writeFileSync(file, `a { content: "${'x'.repeat(300 * 1024)}" }`);
    await waitFor(() => {
      expect(css?.view().problem).toBe('size');
    });
    expect(css.view().css).toBe('a { color: blue }');
    expect(seen.length).toBeGreaterThanOrEqual(5);

    expect(await css.watch(join(dir, 'gone.css'))).toEqual({
      name: 'gone.css',
      css: null,
      problem: 'unreadable',
    });
    expect(await css.watch(null)).toEqual({ name: null, css: null, problem: null });
  });
});
