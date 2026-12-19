// The analyzer utility's side (architecture.md §1, ADR-535): runs main's jobs side by side, each
// through `analyzeFile` or `readChapters`, which vet the file (security.md threat 5) and start the
// tool with the downloads runner. Each answer goes back once the tool has exited; a tool's process
// ID goes as soon as it starts. A cancel aborts the job, which kills the tool's tree.
import type { AnalyzerMessage, AnalyzerReply } from '../main/analysis/analyzer';
import { analyzeFile } from '../main/analysis/analyze';
import { readChapters } from '../main/analysis/chapters';
import { logger } from '../main/util/logger';
import { err, ok, type Result } from '../shared/result';

const log = logger('analysis');

export function analyzerPort(post: (m: AnalyzerReply) => void): (m: AnalyzerMessage) => void {
  const running = new Map<number, AbortController>();
  return (m) => {
    if (m.kind === 'cancel') {
      running.get(m.id)?.abort();
      return;
    }
    const ac = new AbortController();
    running.set(m.id, ac);
    const deps = {
      tools: { resolve: () => Promise.resolve(ok(m.exe)) },
      userData: m.userData,
      spawned: (pid: number) => {
        post({ id: m.id, pid });
      },
    };
    const target = { path: m.path, root: m.root };
    const run: Promise<Result<unknown>> =
      m.kind === 'analyze'
        ? analyzeFile(target, deps, {
            signal: ac.signal,
            durationMs: m.durationMs,
            sampleRate: m.sampleRate,
          })
        : readChapters(target, deps, m.durationMs);
    void run
      .catch((e: unknown) => {
        log.error('analysis failed', e);
        return err('ANALYSIS_FAILED', 'error.analysis.failed');
      })
      .then((result) => {
        running.delete(m.id);
        post({ id: m.id, result });
      });
  };
}
