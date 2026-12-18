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
import type { TagPatch, TagWriter, WriteOptions, Written } from './tag-writer';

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
  patch: TagPatch;
  id3v2Version: 3 | 4;
  preserve: boolean;
  id3v1: Uint8Array | null;
  /** The new file waits for main's `TagCommit` before it replaces the old (ADR-466). */
  staged?: boolean;
}
/** Main's answer to a staged write: whether the new file may replace the old. */
export interface TagCommit {
  id: number;
  commit: boolean;
}
export type TaggerMessage = TagJob | TagCommit;

const bytes = z.custom<Uint8Array>((b) => b instanceof Uint8Array);
/** Values come from the file and are only ever written back to it (ADR-270). */
const PropsSchema = z.record(z.string().max(1000), z.array(z.string()).max(10_000));
const PictureSchema = z.object({
  data: bytes,
  mime: z.string().max(200),
  type: z.string().max(100),
  description: z.string(),
});

const SnapshotSchema = z.object({
  props: PropsSchema,
  pictures: z.array(PictureSchema).max(1000).nullable(),
  id3v1: bytes.refine((b) => b.byteLength === 128).nullable(),
});
/** The tagger's answer: `error` null when the file was replaced, with what it replaced. */
const ReplySchema = z.discriminatedUnion('ok', [
  z.object({ id: z.number().int(), ok: z.literal(false), error: z.enum(CODES) }),
  z.object({
    id: z.number().int(),
    ok: z.literal(true),
    before: SnapshotSchema,
    size: z.number().int().nonnegative(),
    mtimeMs: z.number().int(),
  }),
]);
export type TagReply = z.input<typeof ReplySchema>;
/** A staged write's new file is on disk; this is what it will replace (ADR-466). */
const StagedSchema = z.object({ id: z.number().int(), staged: SnapshotSchema });
export type TagStaged = z.input<typeof StagedSchema>;

/** The tagger as main sees it (Electron's UtilityProcess, or the in-process one in tests). */
export interface TaggerChild {
  postMessage(message: TaggerMessage): void;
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
  interface Pending {
    done: (r: Result<Written>) => void;
    commit: WriteOptions['commit'];
  }
  interface Tagger {
    child: TaggerChild;
    pending: Map<number, Pending>;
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
      const staged = StagedSchema.safeParse(raw);
      if (staged.success) {
        const { id, staged: before } = staged.data;
        const commit = t.pending.get(id)?.commit;
        void (commit ? commit(before).catch(() => false) : Promise.resolve(false)).then((go) => {
          if (t.pending.has(id)) t.child.postMessage({ id, commit: go });
        });
        return;
      }
      const reply = ReplySchema.safeParse(raw);
      if (!reply.success) {
        log.warn('ignored a malformed tagger reply');
        return;
      }
      const r = reply.data;
      const done = t.pending.get(r.id);
      t.pending.delete(r.id);
      done?.done(r.ok ? ok({ before: r.before, size: r.size, mtimeMs: r.mtimeMs }) : fail(r.error));
    });
    t.child.on('exit', (code) => {
      if (current === t) current = null;
      if (t.pending.size > 0) log.warn('the tagger exited during a write', code);
      for (const p of t.pending.values()) p.done(fail('TAGS_FAILED'));
      t.pending.clear();
    });
    current = t;
    return t;
  };

  return {
    async write(path, patch, o) {
      if (o.signal.aborted) return CANCELED;
      const within = await allowed(o.within, deps);
      if (!within) {
        log.warn('refused a tag write outside every library root and staging');
        return fail('SECURITY_PATH');
      }
      clearTimeout(idle);
      const t = tagger();
      const id = nextId++;
      const r = await new Promise<Result<Written>>((resolve) => {
        // A write that hangs (in WebAssembly, or on a dead mount) takes the process with it.
        const timer = setTimeout(() => {
          t.pending.delete(id);
          resolve(TIMEOUT);
          retire(t);
        }, o.timeoutMs);
        t.pending.set(id, {
          done: (result) => {
            clearTimeout(timer);
            resolve(result);
          },
          commit: o.commit,
        });
        t.child.postMessage({
          id,
          path,
          within,
          patch,
          id3v2Version: o.id3v2Version,
          preserve: o.preserve,
          id3v1: o.id3v1 ?? null,
          staged: o.commit !== undefined,
        });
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
