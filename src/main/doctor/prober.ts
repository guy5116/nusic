// Main's side of the prober utility (phase-4 §4.8, ADR-291): one process per batch, killed when
// it is done, stalls or answers nonsense. Main checks each answer with zod and never reads the
// files itself; a file without a good answer counts as failed.
import { z } from 'zod';
import type {
  ProbeFile,
  ProbeJob,
  ProbeReply,
  SpliceFile,
  SpliceReply,
} from '../../utility/probe-core';
import { logger } from '../util/logger';

const log = logger('doctor');

/** The utility as main sees it (Electron's UtilityProcess, or an in-process one in tests). */
export interface ProberChild {
  postMessage(job: ProbeJob): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

const id = z.number().int().nonnegative();
const offset = z.number().int().nonnegative();
const ProbeReplySchema = z.union([
  z.object({
    id,
    ok: z.literal(true),
    size: offset,
    start: offset,
    end: offset,
    mp3: z
      .object({ at: offset, len: offset, header: z.enum(['xing', 'info', 'vbri', 'none']) })
      .nullable(),
    hash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .nullable(),
  }),
  z.object({ id, ok: z.literal(false) }),
]);
const SpliceReplySchema = z.union([
  z.object({ id, ok: z.literal(true), sha: z.string().regex(/^[0-9a-f]{64}$/) }),
  z.object({ id, ok: z.literal(false), error: z.enum(['path', 'readonly', 'changed', 'failed']) }),
]);
const DoneSchema = z.object({ done: z.literal(true) });

export function createProber(spawn: () => ProberChild, stallMs = 120_000) {
  function run<T extends { id: number }>(
    job: ProbeJob,
    schema: z.ZodType<T>,
  ): Promise<Map<number, T>> {
    return new Promise((resolve) => {
      const out = new Map<number, T>();
      const child = spawn();
      let settled = false;
      let timer: NodeJS.Timeout | undefined;
      const done = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        resolve(out);
      };
      const arm = (): void => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          log.warn('the prober stalled');
          done();
        }, stallMs);
      };
      child.on('message', (raw) => {
        arm();
        const r = schema.safeParse(raw);
        if (r.success) out.set(r.data.id, r.data);
        else {
          if (!DoneSchema.safeParse(raw).success) log.warn('ignored a malformed prober reply');
          done();
        }
      });
      child.on('exit', (code) => {
        if (!settled) log.warn('the prober exited early', code);
        done();
      });
      arm();
      child.postMessage(job);
    });
  }
  return {
    probe: (files: ProbeFile[], hash: boolean): Promise<Map<number, ProbeReply>> =>
      run({ files, hash }, ProbeReplySchema),
    splice: (files: SpliceFile[]): Promise<Map<number, SpliceReply>> =>
      run({ splice: files }, SpliceReplySchema),
  };
}
export type Prober = ReturnType<typeof createProber>;
