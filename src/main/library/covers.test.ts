// The cover store on a real database (phase-1 §1.2): originals by hash, limits, thumbnails from
// a fake tasks window, failures that are never retried, and pruning.
import { createHash } from 'node:crypto';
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
import type Database from 'better-sqlite3';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ART_SIZES,
  COVER_MAX_BYTES,
  CoverResultSchema,
  type CoverResult,
} from '../../shared/covers';
import { openDatabase } from '../db/database';
import { coverFile, Covers } from './covers';

const audio = join(import.meta.dirname, '../../../tests/fixtures/generated/audio');
const png = new Uint8Array(readFileSync(join(audio, 'cover.png')));
const jpg = new Uint8Array(readFileSync(join(audio, 'cover.jpg')));
const webp = new Uint8Array(readFileSync(join(audio, 'cover.webp')));
const sha = (b: Uint8Array): string => createHash('sha256').update(b).digest('hex');

const thumbs = (hash: string): Extract<CoverResult, { ok: true }> => ({
  hash,
  ok: true,
  width: 600,
  height: 600,
  thumbs: ART_SIZES.map((size) => ({ size, bytes: webp })),
});

interface Env {
  covers: Covers;
  dir: string;
  sqlite: Database.Database;
  decode: ReturnType<typeof vi.fn<(hash: string, bytes: Uint8Array) => Promise<CoverResult>>>;
  changed: ReturnType<typeof vi.fn>;
  state(hash: string): string | undefined;
}

function setup(): Env {
  const tmp = mkdtempSync(join(tmpdir(), 'nusic-covers-'));
  const opened = openDatabase({
    file: join(tmp, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(tmp, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const { sqlite } = opened.value;
  const dir = join(tmp, 'covers');
  const decode = vi.fn((hash: string) => Promise.resolve(thumbs(hash)));
  const changed = vi.fn();
  const covers = new Covers({ sqlite, dir, decode, onChanged: changed });
  const state = (hash: string): string | undefined =>
    sqlite.prepare('SELECT state FROM covers WHERE hash = ?').pluck().get(hash) as
      string | undefined;
  return {
    covers,
    dir,
    sqlite,
    decode,
    changed,
    state,
  };
}

const waitState = (env: Env, hash: string, state: string): Promise<void> =>
  vi.waitFor(
    () => {
      expect(env.state(hash)).toBe(state);
    },
    { timeout: 20_000, interval: 50 },
  );

describe('cover store', () => {
  let env: Env;
  beforeEach(() => {
    env = setup();
  });

  it('keeps the original bytes untouched under their SHA-256 and makes thumbnails once', async () => {
    const hash = sha(png);
    await env.covers.store([{ hash, bytes: png }]);
    expect(new Uint8Array(readFileSync(join(env.dir, hash)))).toEqual(png);
    await waitState(env, hash, 'ready');
    for (const size of [64, 256, 1024])
      expect(existsSync(join(env.dir, `${hash}.${String(size)}.webp`))).toBe(true);
    expect(env.sqlite.prepare('SELECT mime, bytes, width FROM covers').get()).toEqual({
      mime: 'image/png',
      bytes: png.byteLength,
      width: 600,
    });
    expect(env.changed).toHaveBeenCalledTimes(1);
    // Storing the same cover again neither rewrites it nor decodes it again.
    await env.covers.store([{ hash, bytes: png }]);
    env.covers.kick();
    await new Promise((r) => setTimeout(r, 20));
    expect(env.decode).toHaveBeenCalledTimes(1);
    expect(env.covers.hashes()).toEqual([hash]);
  });

  it('refuses covers over the size limit, non-images and bytes that do not match their hash', async () => {
    const huge = new Uint8Array(COVER_MAX_BYTES + 1);
    huge.set(png);
    const text = new TextEncoder().encode('<svg onload=alert(1)>');
    await env.covers.store([
      { hash: sha(huge), bytes: huge },
      { hash: sha(text), bytes: text },
      { hash: sha(png), bytes: jpg },
    ]);
    expect(env.covers.hashes()).toEqual([]);
    expect(existsSync(env.dir)).toBe(false);
    expect(env.decode).not.toHaveBeenCalled();
  });

  it('marks a cover the tasks window refused, crashed on or timed out on as failed, once', async () => {
    const reasons = ['too_large', 'undecodable', 'crashed', 'timeout'] as const;
    const images = [png, jpg, webp, new Uint8Array([...png, 0])];
    env.decode.mockImplementation((hash: string) => {
      const i = images.findIndex((b) => sha(b) === hash);
      return Promise.resolve({ hash, ok: false, reason: reasons[i] ?? 'crashed' });
    });
    await env.covers.store(images.map((b) => ({ hash: sha(b), bytes: b })));
    for (const b of images) await waitState(env, sha(b), 'failed');
    expect(env.decode).toHaveBeenCalledTimes(4);
    env.covers.kick();
    await new Promise((r) => setTimeout(r, 20));
    expect(env.decode).toHaveBeenCalledTimes(4); // never retried
    expect(env.covers.counts()).toEqual({ ready: 0, pending: 0, failed: 4 });
    expect(existsSync(join(env.dir, `${sha(png)}.256.webp`))).toBe(false);
  });

  it('keeps a cover pending while the tasks window cannot start, and makes it later', async () => {
    env.decode.mockRejectedValueOnce(new Error('load failed'));
    const hash = sha(png);
    await env.covers.store([{ hash, bytes: png }]);
    await vi.waitFor(
      () => {
        expect(env.decode).toHaveBeenCalledTimes(1);
      },
      { timeout: 20_000, interval: 50 },
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(env.state(hash)).toBe('pending');
    env.covers.kick();
    await waitState(env, hash, 'ready');
  });

  it('ignores a result for another cover', async () => {
    env.decode.mockImplementation(() => Promise.resolve(thumbs(sha(jpg))));
    const hash = sha(png);
    await env.covers.store([{ hash, bytes: png }]);
    await waitState(env, hash, 'failed');
    expect(existsSync(join(env.dir, `${sha(jpg)}.64.webp`))).toBe(false);
  });

  it('serves thumbnails by hash and size only', () => {
    const hash = sha(png);
    expect(env.covers.resolve(`${hash}/256`)).toEqual({
      path: join(env.dir, `${hash}.256.webp`),
      root: env.dir,
    });
    for (const id of [
      hash,
      `${hash}/512`,
      `${hash.toUpperCase()}/64`,
      `../${hash}/64`,
      `${hash}/64/x`,
    ])
      expect(env.covers.resolve(id)).toBeNull();
  });

  it('prunes covers nothing points at, with their files', async () => {
    const [a, b] = [sha(png), sha(jpg)];
    await env.covers.store([
      { hash: a, bytes: png },
      { hash: b, bytes: jpg },
    ]);
    await waitState(env, a, 'ready');
    await waitState(env, b, 'ready');
    env.sqlite.prepare("INSERT INTO library_roots (path, mode) VALUES ('/m', 'watched')").run();
    env.sqlite
      .prepare(
        `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key, cover_hash)
         VALUES (1, 'a.mp3', 1, 1, 'a', 'a', ?)`,
      )
      .run(a);
    await env.covers.prune();
    expect(env.covers.hashes()).toEqual([a]);
    expect(existsSync(join(env.dir, b))).toBe(false);
    expect(existsSync(join(env.dir, `${b}.1024.webp`))).toBe(false);
    expect(existsSync(join(env.dir, `${a}.1024.webp`))).toBe(true);
  });

  // A covers row from a database Nusic didn't write (a restored backup, a portable library: S3-2)
  // names no file outside the covers folder, for pruning or for thumbnails.
  it('never deletes, reads or writes a file a hostile cover row names', async () => {
    const home = join(env.dir, '..', 'home', '.ssh');
    mkdirSync(home, { recursive: true });
    const victim = join(home, 'id_ed25519');
    writeFileSync(victim, 'SECRET');
    const image = join(home, 'photo.png');
    writeFileSync(image, png);
    const add = env.sqlite.prepare(
      "INSERT INTO covers (hash, mime, bytes, state) VALUES (?, 'image/png', 1, ?)",
    );
    add.run('../home/.ssh/id_ed25519', 'failed');
    add.run('../home/.ssh/photo.png', 'pending');
    // A song uses the pending one, so pruning leaves it for the thumbnail pass.
    env.sqlite.prepare("INSERT INTO library_roots (path, mode) VALUES ('/m', 'watched')").run();
    env.sqlite
      .prepare(
        `INSERT INTO tracks (root_id, rel_path, size, mtime_ms, title, sort_key, cover_hash)
         VALUES (1, 'a.mp3', 1, 1, 'a', 'a', '../home/.ssh/photo.png')`,
      )
      .run();
    await env.covers.prune();
    expect(readFileSync(victim, 'utf8')).toBe('SECRET');
    env.covers.kick();
    await waitState(env, '../home/.ssh/photo.png', 'failed');
    expect(env.decode).not.toHaveBeenCalled();
    expect(readdirSync(home).sort()).toEqual(['id_ed25519', 'photo.png']);
  });

  it('names a stored cover’s files only by a SHA-256', () => {
    const a = sha(png);
    expect(coverFile(env.dir, a, '.64.webp')).toBe(join(env.dir, `${a}.64.webp`));
    expect(coverFile(env.dir, '../../etc/passwd')).toBeNull();
    expect(coverFile(env.dir, a.toUpperCase())).toBeNull();
  });
});

describe('what the tasks window may send back', () => {
  const hash = sha(png);
  const ok = thumbs(hash);
  it('accepts three WebP thumbnails and a failure reason', () => {
    expect(CoverResultSchema.safeParse(ok).success).toBe(true);
    expect(CoverResultSchema.safeParse({ hash, ok: false, reason: 'undecodable' }).success).toBe(
      true,
    );
  });

  it.each([
    [
      'a PNG posing as a thumbnail',
      { ...ok, thumbs: ok.thumbs.map((t) => ({ ...t, bytes: png })) },
    ],
    [
      'an oversized thumbnail',
      {
        ...ok,
        thumbs: ok.thumbs.map((t) => {
          const big = new Uint8Array(4 * 1024 * 1024 + 1);
          big.set(webp);
          return { ...t, bytes: big };
        }),
      },
    ],
    ['a missing size', { ...ok, thumbs: ok.thumbs.slice(1) }],
    ['a duplicate size', { ...ok, thumbs: [ok.thumbs[0], ok.thumbs[0], ok.thumbs[1]] }],
    ['an unknown size', { ...ok, thumbs: ok.thumbs.map((t) => ({ ...t, size: 512 })) }],
    ['a side over 10,000 px', { ...ok, width: 10_001 }],
    ['a hash that is not one', { ...ok, hash: '../../etc/passwd' }],
    [
      'bytes that are not bytes',
      { ...ok, thumbs: ok.thumbs.map((t) => ({ ...t, bytes: 'UklGRg==' })) },
    ],
  ])('rejects %s', (_name, value) => {
    expect(CoverResultSchema.safeParse(value).success).toBe(false);
  });
});
