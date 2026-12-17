// The Doctor's checks run on a worker thread over a read-only connection (architecture.md §3: a
// query that can't stay within 16 ms at 50k tracks leaves main; WAL lets it read beside main's
// writes). Bundled as `doctor-checks.js`; main talks to it through `checksOffThread`.
import Database from 'better-sqlite3';
import { isMainThread, parentPort, Worker, workerData } from 'node:worker_threads';
import type { CheckId, DoctorSummary, Finding } from '../../shared/doctor';
import { logger } from '../util/logger';
import { createChecks } from './checks';

interface Job {
  nusicDoctorChecks: string;
}
interface Ask {
  id: number;
  /** null: the summary. */
  check: CheckId | null;
}
type Reply = { id: number; ok: true; value: unknown } | { id: number; ok: false };

export interface ChecksApi {
  summary(): Promise<Omit<DoctorSummary, 'probe'>>;
  findings(check: CheckId): Promise<{ findings: Finding[]; total: number }>;
}

/** One long-lived worker, started on the first question and again after it dies. */
export function checksOffThread(dbFile: string, workerFile: string): ChecksApi & { stop(): void } {
  const log = logger('doctor');
  let worker: Worker | null = null;
  let next = 0;
  const waiting = new Map<number, (r: Reply) => void>();
  const start = (): Worker => {
    if (worker) return worker;
    const job: Job = { nusicDoctorChecks: dbFile };
    const w = new Worker(workerFile, { workerData: job });
    w.on('message', (m: Reply) => {
      waiting.get(m.id)?.(m);
      waiting.delete(m.id);
    });
    const fail = (e?: unknown): void => {
      if (e) log.error('the checks worker failed', e);
      if (worker === w) worker = null;
      for (const [id, settle] of waiting) settle({ id, ok: false });
      waiting.clear();
    };
    w.on('error', fail);
    w.on('exit', () => {
      fail();
    });
    w.unref();
    return (worker = w);
  };
  const ask = <T>(check: CheckId | null): Promise<T> =>
    new Promise((resolve, reject) => {
      const id = ++next;
      waiting.set(id, (r) => {
        if (r.ok) resolve(r.value as T);
        else reject(new Error('the Doctor could not read the library'));
      });
      const a: Ask = { id, check };
      start().postMessage(a);
    });
  return {
    summary: () => ask(null),
    findings: (check) => ask(check),
    stop: () => {
      void worker?.terminate();
      worker = null;
    },
  };
}

function isJob(data: unknown): data is Job {
  return typeof data === 'object' && data !== null && 'nusicDoctorChecks' in data;
}

if (!isMainThread && parentPort && isJob(workerData)) {
  const port = parentPort;
  const db = new Database(workerData.nusicDoctorChecks, { readonly: true, fileMustExist: true });
  const checks = createChecks(db);
  port.on('message', (a: Ask) => {
    try {
      const value = a.check === null ? checks.summary() : checks.findings(a.check);
      port.postMessage({ id: a.id, ok: true, value } satisfies Reply);
    } catch {
      port.postMessage({ id: a.id, ok: false } satisfies Reply);
    }
  });
}
