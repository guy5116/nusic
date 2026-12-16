// The TagWriter's side in main: which folders a write may happen in, and the tagger process's
// life (started on demand, closed when idle, a crash or a hang fails only what it had in hand).
// The writes themselves are tag-core.test.ts; here the tagger runs in-process.
import { EventEmitter } from 'node:events';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseFile } from 'music-metadata';
import { describe, expect, it, vi } from 'vitest';
import { inProcessTagger } from '../../../tests/fixtures/tagger';
import { createTaglibTagWriter, type TaggerChild, type TagJob } from './taglib-tag-writer';
import { patchOf, type Tags, type WriteOptions } from './tag-writer';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 20 });
const SINE = join(import.meta.dirname, '../../../tests/fixtures/generated/audio/sine.flac');

const TAG_VALUES: Tags = {
  title: 'Title',
  artists: ['A', 'B'],
  album: null,
  albumArtists: [],
  track: null,
  disc: null,
  year: null,
  genres: [],
  cover: null,
  custom: {},
};
const TAGS = patchOf(TAG_VALUES);

function setup(spawnChild: () => TaggerChild = inProcessTagger) {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-tagwriter-'));
  const root = join(dir, 'Music');
  const staging = join(dir, 'userData', 'staging');
  const job = join(staging, 'job-1');
  mkdirSync(root, { recursive: true });
  mkdirSync(job, { recursive: true });
  const file = join(job, 'x.flac');
  copyFileSync(SINE, file);
  const spawned: TaggerChild[] = [];
  const writer = createTaglibTagWriter({
    spawn: () => {
      const c = spawnChild();
      spawned.push(c);
      return c;
    },
    roots: () => [root],
    staging,
    idleMs: 100,
  });
  const opts: WriteOptions = {
    within: job,
    id3v2Version: 4,
    preserve: false,
    signal: new AbortController().signal,
    timeoutMs: 20_000,
  };
  return { dir, root, job, file, spawned, writer, opts };
}

/** A tagger that answers nothing, or `reply` for every job. */
function scripted(reply?: (job: TagJob) => unknown): () => TaggerChild & { exits: number } {
  return () => {
    const events = new EventEmitter();
    const child = {
      exits: 0,
      postMessage(job: TagJob) {
        if (reply) setImmediate(() => events.emit('message', reply(job)));
      },
      on(event: 'message' | 'exit', listener: (x: never) => void) {
        events.on(event, listener as (x: unknown) => void);
        return events;
      },
      kill() {
        child.exits++;
        setImmediate(() => events.emit('exit', 0));
        return true;
      },
    };
    return child;
  };
}

describe('taglib TagWriter (main)', () => {
  it('writes through the tagger, started on demand and closed after being idle', async () => {
    const { file, spawned, writer, opts } = setup();
    expect(spawned).toHaveLength(0);
    const first = await writer.write(file, TAGS, opts);
    expect(first).toMatchObject({ ok: true, value: { size: statSync(file).size } });
    const again = patchOf({ ...TAG_VALUES, title: 'Again' });
    expect(await writer.write(file, again, opts)).toMatchObject({
      ok: true,
      value: { before: { props: { title: ['Title'] }, pictures: null, id3v1: null } },
    });
    expect(spawned).toHaveLength(1);
    expect((await parseFile(file)).common).toMatchObject({ title: 'Again', artists: ['A', 'B'] });

    const exited = vi.fn();
    spawned[0]?.on('exit', exited);
    await waitFor(() => {
      expect(exited).toHaveBeenCalled();
    });
    expect(await writer.write(file, TAGS, opts)).toMatchObject({ ok: true });
    expect(spawned).toHaveLength(2);
  });

  it('refuses a folder outside every library root and staging, without starting the tagger', async () => {
    const { dir, root, file, spawned, writer, opts } = setup();
    const before = readFileSync(file);
    const outside = join(dir, 'elsewhere');
    mkdirSync(outside);
    const staging = join(dir, 'userData', 'staging'); // only a job's folder in it
    for (const within of [outside, dir, join(dir, 'userData'), staging, join(dir, 'missing')])
      expect(await writer.write(file, TAGS, { ...opts, within })).toMatchObject({
        ok: false,
        error: { code: 'SECURITY_PATH' },
      });
    // A library root itself, and any folder in it, may be written.
    const inRoot = join(root, 'x.flac');
    copyFileSync(SINE, inRoot);
    expect(await writer.write(inRoot, TAGS, { ...opts, within: root })).toMatchObject({
      ok: true,
    });
    expect(spawned).toHaveLength(1);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('refuses a file outside the folder it was given, through a symlink too', async () => {
    const { root, job, writer, opts } = setup();
    const other = join(root, 'other.flac');
    copyFileSync(SINE, other);
    const before = readFileSync(other);
    expect(await writer.write(other, TAGS, opts)).toMatchObject({
      error: { code: 'SECURITY_PATH' },
    });
    if (process.platform !== 'win32') {
      symlinkSync(other, join(job, 'link.flac'));
      expect(await writer.write(join(job, 'link.flac'), TAGS, opts)).toMatchObject({
        error: { code: 'SECURITY_PATH' },
      });
    }
    expect(readFileSync(other).equals(before)).toBe(true);
  });

  it('starts nothing for a write canceled before it began', async () => {
    const { file, spawned, writer, opts } = setup();
    const before = readFileSync(file);
    const ac = new AbortController();
    ac.abort();
    expect(await writer.write(file, TAGS, { ...opts, signal: ac.signal })).toMatchObject({
      error: { code: 'CANCELED' },
    });
    expect(spawned).toHaveLength(0);
    expect(readFileSync(file).equals(before)).toBe(true);
  });

  it('fails the write a crash interrupts; the next write starts a new tagger', async () => {
    let crash = true;
    const { file, spawned, writer, opts } = setup(() => {
      if (!crash) return inProcessTagger();
      const child = scripted()();
      return { ...child, postMessage: () => child.kill() };
    });
    expect(await writer.write(file, TAGS, opts)).toMatchObject({
      error: { code: 'TAGS_FAILED' },
    });
    crash = false;
    expect(await writer.write(file, TAGS, opts)).toMatchObject({ ok: true });
    expect(spawned).toHaveLength(2);
  });

  it('kills a tagger that hangs or answers nonsense, and times the write out', async () => {
    const hang = scripted((job) => ({ id: job.id, ok: false, error: 'NOT_A_CODE' }));
    const { file, spawned, writer, opts } = setup(hang);
    expect(await writer.write(file, TAGS, { ...opts, timeoutMs: 200 })).toMatchObject({
      error: { code: 'TIMEOUT' },
    });
    expect((spawned[0] as ReturnType<typeof hang>).exits).toBe(1);
  });

  it('passes on what the tagger refused', async () => {
    const { file, writer, opts } = setup(
      scripted((job) => ({ id: job.id, ok: false, error: 'TAGS_READONLY' })),
    );
    expect(await writer.write(file, TAGS, opts)).toEqual({
      ok: false,
      error: { code: 'TAGS_READONLY', messageKey: 'error.tags.readonly' },
    });
  });
});
