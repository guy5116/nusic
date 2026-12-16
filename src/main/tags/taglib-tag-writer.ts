// The TagWriter (ADR-009, ADR-127): taglib-wasm in the `tagger` utility process, never in main,
// because writing tags means parsing untrusted bytes (security.md §1 #4). Main checks that the
// folder a write is confined to is a registered library root (or inside one) or a job's folder
// in staging, and sends its real path; the tagger resolves the file, re-asserts that it is
// inside that folder and writes atomically
// (src/utility/tag-core.ts). The process starts on demand and is closed after 60 s idle
// (architecture.md §1).
import { realpath } from 'node:fs/promises';
import { relative } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../../shared/result';
import { logger } from '../util/logger';
import { isInside } from '../util/paths';
import type { Tags, TagWriter } from './tag-writer';

const log = logger('tags');

const CODES = [
  'SECURITY_PATH',
  'TAGS_READONLY',
  'TAGS_UNSUPPORTED',
  'TAGS_TOO_LARGE',
  'TAGS_FAILED',
] as const;
export type TagError = (typeof CODES)[number];

const MESSAGES: Record<TagError, string> = {
  SECURITY_PATH: 'error.tags.outside',
  TAGS_READONLY: 'error.tags.readonly',
  TAGS_UNSUPPORTED: 'error.tags.unsupported',
  TAGS_TOO_LARGE: 'error.tags.tooLarge',
  TAGS_FAILED: 'error.tags.failed',
};

/** One write, as main sends it to the tagger. */
export interface TagJob {
  id: number;
  path: string;
  within: string;
  tags: Tags;
  id3v2Version: 3 | 4;
}

/** The tagger's answer: null when the file was replaced. */
const ReplySchema = z.object({ id: z.number().int(), error: z.enum(CODES).nullable() });

/** The tagger as main sees it (Electron's UtilityProcess, or the in-process one in tests). */
export interface TaggerChild {
  postMessage(job: TagJob): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

export interface TaglibTagWriterDeps {
  spawn: () => TaggerChild;
  /** Every active library root: a write may happen in one, or in any folder inside it. */
  roots: () => string[];
  /** The staging folder: a write may happen in a job's folder inside it. */
  staging: string;
  idleMs?: number;
}

const fail = (code: TagError): Result<never> => err(code, MESSAGES[code]);
const CANCELED = err('CANCELED', 'error.download.canceled');
const TIMEOUT = err('TIMEOUT', 'error.tags.timeout');

/** `within`'s real path, if it is a library root, inside one, or a job's folder in staging. */
async function allowed(within: string, deps: TaglibTagWriterDeps): Promise<string | null> {
  const real = await realpath(within).catch(() => null);
  if (!real) return null;
  const staging = await realpath(deps.staging).catch(() => null);
  if (staging && isInside(real, staging)) return real;
  for (const root of deps.roots()) {
    const r = await realpath(root).catch(() => null);
    if (r && (relative(r, real) === '' || isInside(real, r))) return real;
  }
  return null;
}

export function createTaglibTagWriter(deps: TaglibTagWriterDeps): TagWriter {
  interface Tagger {
    child: TaggerChild;
    pending: Map<number, (r: Result<void>) => void>;
  }
  let current: Tagger | null = null;
  let nextId = 0;
  let idle: NodeJS.Timeout | undefined;

  /** Stops a tagger; whatever it still had in hand fails when it exits. */
  const retire = (t: Tagger): void => {
    if (current === t) current = null;
    t.child.kill();
  };

  const tagger = (): Tagger => {
    if (current) return current;
    const t: Tagger = { child: deps.spawn(), pending: new Map() };
    t.child.on('message', (raw) => {
      const reply = ReplySchema.safeParse(raw);
      if (!reply.success) {
        log.warn('ignored a malformed tagger reply');
        return;
      }
      const { id, error } = reply.data;
      const done = t.pending.get(id);
      t.pending.delete(id);
      done?.(error ? fail(error) : ok(undefined));
    });
    t.child.on('exit', (code) => {
      if (current === t) current = null;
      if (t.pending.size > 0) log.warn('the tagger exited during a write', code);
      for (const done of t.pending.values()) done(fail('TAGS_FAILED'));
      t.pending.clear();
    });
    current = t;
    return t;
  };

  return {
    async write(path, tags, o) {
      if (o.signal.aborted) return CANCELED;
      const within = await allowed(o.within, deps);
      if (!within) {
        log.warn('refused a tag write outside every library root and staging');
        return fail('SECURITY_PATH');
      }
      clearTimeout(idle);
      const t = tagger();
      const id = nextId++;
      const r = await new Promise<Result<void>>((resolve) => {
        // A write that hangs (in WebAssembly, or on a dead mount) takes the process with it.
        const timer = setTimeout(() => {
          t.pending.delete(id);
          resolve(TIMEOUT);
          retire(t);
        }, o.timeoutMs);
        t.pending.set(id, (result) => {
          clearTimeout(timer);
          resolve(result);
        });
        t.child.postMessage({ id, path, within, tags, id3v2Version: o.id3v2Version });
      });
      if (current === t && t.pending.size === 0) {
        idle = setTimeout(() => {
          if (t.pending.size === 0) retire(t);
        }, deps.idleMs ?? 60_000);
        idle.unref();
      }
      return r;
    },
  };
}
