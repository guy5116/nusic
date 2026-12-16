// Runs tree verification on a worker thread (ADR-029, ADR-083) and remembers, for this session,
// which installs passed. A managed tool is spawned only after `ensureVerified` succeeds.
import { Worker } from 'node:worker_threads';
import { z } from 'zod';
import { err, ok, type Result } from '../../shared/result';
import { logger } from '../util/logger';
import { readInstall, type InstallName } from './layout';
import type { ManifestFile, VerifyJob } from './tree';

const log = logger('tools');

export const VERIFY_TIMEOUT_MS = 120_000;

const ReplySchema = z.object({
  problems: z.array(
    z.object({
      path: z.string(),
      kind: z.enum(['missing', 'extra', 'size', 'hash', 'symlink', 'special', 'unreadable']),
    }),
  ),
});

/** Verifies `root` against `manifest` on a worker running `workerFile` (the bundled tree.ts). */
export function verifyTreeOffThread(
  root: string,
  manifest: ManifestFile[],
  workerFile: string,
  timeoutMs = VERIFY_TIMEOUT_MS,
): Promise<Result<void>> {
  return new Promise((resolve) => {
    const job: VerifyJob = { nusicVerifyTree: { root, manifest } };
    const worker = new Worker(workerFile, { workerData: job });
    let settled = false;
    const settle = (r: Result<void>): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(r);
    };
    const timer = setTimeout(() => {
      settle(err('TOOL_VERIFY_FAILED', 'error.tool.verifyFailed', 'timeout'));
    }, timeoutMs);
    worker.once('message', (msg: unknown) => {
      const reply = ReplySchema.safeParse(msg);
      if (!reply.success) {
        settle(err('TOOL_VERIFY_FAILED', 'error.tool.verifyFailed'));
        return;
      }
      const { problems } = reply.data;
      if (problems.length === 0) {
        settle(ok(undefined));
        return;
      }
      // Paths inside a tool tree are safe to show; the tree's own location is not included.
      const detail = problems
        .slice(0, 5)
        .map((p) => `${p.kind}: ${p.path || '.'}`)
        .join('; ');
      log.warn('tool tree does not match its manifest', detail);
      settle(err('TOOL_TAMPERED', 'error.tool.tampered', detail));
    });
    worker.once('error', (e) => {
      log.warn('tool verification worker failed', e);
      settle(err('TOOL_VERIFY_FAILED', 'error.tool.verifyFailed'));
    });
    worker.once('exit', () => {
      settle(err('TOOL_VERIFY_FAILED', 'error.tool.verifyFailed'));
    });
  });
}

const verified = new Set<string>();

/**
 * Verifies the active version of a managed install once per session. Later calls for the same
 * version return at once; a failure is not cached, so a reinstall can be checked again.
 */
export async function ensureVerified(
  toolsDir: string,
  install: InstallName,
  workerFile: string,
): Promise<Result<void>> {
  const active = await readInstall(toolsDir, install);
  if (!active.ok) return active;
  const key = `${install}@${active.value.version}`;
  if (verified.has(key)) return ok(undefined);
  const r = await verifyTreeOffThread(active.value.root, active.value.pin.files, workerFile);
  if (r.ok) verified.add(key);
  return r;
}

/** Forgets `install`'s pass, so its next spawn verifies again (after a failed Verify). */
export function forgetVerified(install: InstallName): void {
  for (const key of verified) if (key.startsWith(`${install}@`)) verified.delete(key);
}

/** For tests: forget which installs passed. */
export function resetVerified(): void {
  verified.clear();
}
