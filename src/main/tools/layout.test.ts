import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { activate, PinSchema, readInstall, rollback, versionDir, writePin } from './layout';
import { createManifest } from './tree';
import { ensureVerified, resetVerified } from './verify';

const WORKER = fileURLToPath(new URL('./tree.ts', import.meta.url));
let tools: string;
beforeEach(() => {
  tools = mkdtempSync(join(tmpdir(), 'nusic-tools-'));
  resetVerified();
});

/** Puts a fake deno <version> in place and pins it. */
async function install(version: string): Promise<void> {
  const dir = versionDir(tools, 'deno', version);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'deno'), `deno ${version}`);
  await writePin(tools, 'deno', version, {
    schemaVersion: 1,
    executables: { deno: 'deno' },
    files: await createManifest(dir),
  });
}

const pointer = (): unknown =>
  JSON.parse(readFileSync(join(tools, 'deno', 'current.json'), 'utf8'));

describe('managed tool layout', () => {
  it('switches the current pointer, keeps one previous version and deletes the rest', async () => {
    expect((await readInstall(tools, 'deno')).ok).toBe(false);
    for (const v of ['1.0.0', '1.1.0', '1.2.0']) {
      await install(v);
      expect(await activate(tools, 'deno', v)).toEqual({ ok: true, value: undefined });
    }
    expect(pointer()).toEqual({ current: '1.2.0', previous: '1.1.0' });
    expect(readdirSync(join(tools, 'deno')).sort()).toEqual([
      '1.1.0',
      '1.1.0.pin.json',
      '1.2.0',
      '1.2.0.pin.json',
      'current.json',
    ]);
    const active = await readInstall(tools, 'deno');
    expect(active.ok && [active.value.version, active.value.previous, active.value.root]).toEqual([
      '1.2.0',
      '1.1.0',
      join(tools, 'deno', '1.2.0'),
    ]);
  });

  it('rolls back to the previous version and forward again', async () => {
    await install('1.0.0');
    await activate(tools, 'deno', '1.0.0');
    expect((await rollback(tools, 'deno')).ok).toBe(false); // nothing to go back to
    await install('2.0.0');
    await activate(tools, 'deno', '2.0.0');
    expect((await rollback(tools, 'deno')).ok).toBe(true);
    expect(pointer()).toEqual({ current: '1.0.0', previous: '2.0.0' });
    expect((await rollback(tools, 'deno')).ok).toBe(true);
    expect(pointer()).toEqual({ current: '2.0.0', previous: '1.0.0' });
    // Re-activating the current version keeps the previous one.
    await activate(tools, 'deno', '2.0.0');
    expect(pointer()).toEqual({ current: '2.0.0', previous: '1.0.0' });
  });

  it('refuses to activate a version that is not fully installed or has a bad name', async () => {
    mkdirSync(versionDir(tools, 'deno', '3.0.0'), { recursive: true }); // files but no pin
    for (const v of ['3.0.0', '9.9.9', '../evil', '..', 'current.json', 'a/b', ''])
      expect(await activate(tools, 'deno', v)).toMatchObject({ ok: false });
    expect(existsSync(join(tools, 'deno', 'current.json'))).toBe(false);
    // A release whose version names a layout file never becomes a folder path.
    for (const v of ['current.json', '1.0.pin.json', '..', 'a/b'])
      expect(() => versionDir(tools, 'deno', v)).toThrow();
  });

  it('treats a tampered pointer or pin as not installed', async () => {
    await install('1.0.0');
    await activate(tools, 'deno', '1.0.0');
    writeFileSync(join(tools, 'deno', 'current.json'), '{"current":"../../etc"}');
    expect(await readInstall(tools, 'deno')).toMatchObject({
      ok: false,
      error: { code: 'TOOL_NOT_INSTALLED' },
    });
    writeFileSync(join(tools, 'deno', 'current.json'), '{"current":"1.0.0"}');
    writeFileSync(join(tools, 'deno', '1.0.0.pin.json'), '{"schemaVersion":1}');
    expect(await readInstall(tools, 'deno')).toMatchObject({
      ok: false,
      error: { code: 'TOOL_PIN_INVALID' },
    });
  });

  it.each([
    [
      'an absolute path',
      { executables: {}, files: [{ path: '/etc/passwd', size: 1, sha256: 'a'.repeat(64) }] },
    ],
    [
      'a parent segment',
      { executables: {}, files: [{ path: 'a/../../b', size: 1, sha256: 'a'.repeat(64) }] },
    ],
    [
      'a backslash',
      { executables: {}, files: [{ path: 'a\\b', size: 1, sha256: 'a'.repeat(64) }] },
    ],
    [
      'a drive letter',
      { executables: {}, files: [{ path: 'C:x', size: 1, sha256: 'a'.repeat(64) }] },
    ],
    ['a bad hash', { executables: {}, files: [{ path: 'a', size: 1, sha256: 'xyz' }] }],
    [
      'a duplicate path',
      {
        executables: {},
        files: [1, 2].map(() => ({ path: 'a', size: 1, sha256: 'a'.repeat(64) })),
      },
    ],
    ['an unlisted executable', { executables: { deno: 'deno' }, files: [] }],
  ])('rejects a pin with %s', (_name, pin) => {
    expect(PinSchema.safeParse({ schemaVersion: 1, ...pin }).success).toBe(false);
  });
});

describe('per-session verification of a managed install', () => {
  it('verifies once per version and does not cache a failure', async () => {
    await install('1.0.0');
    await activate(tools, 'deno', '1.0.0');
    expect((await ensureVerified(tools, 'deno', WORKER)).ok).toBe(true);
    // Changed after a passing check: caught next session, not this one (ADR-029).
    writeFileSync(join(versionDir(tools, 'deno', '1.0.0'), 'deno'), 'evil!!!!!!!');
    expect((await ensureVerified(tools, 'deno', WORKER)).ok).toBe(true);
    resetVerified(); // a new session
    expect(await ensureVerified(tools, 'deno', WORKER)).toMatchObject({
      ok: false,
      error: { code: 'TOOL_TAMPERED' },
    });
    expect(await ensureVerified(tools, 'deno', WORKER)).toMatchObject({ ok: false });
  });

  it('refuses when nothing is installed', async () => {
    expect(await ensureVerified(tools, 'yt-dlp', WORKER)).toMatchObject({
      ok: false,
      error: { code: 'TOOL_NOT_INSTALLED' },
    });
  });
});
