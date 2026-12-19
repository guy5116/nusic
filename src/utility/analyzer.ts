// Analyzer utility process (architecture.md §1, ADR-535): loudness analysis and chapter reads run
// ffmpeg and ffprobe from here, never from main. Main checks every answer and closes the process
// after 60 s idle. Log lines go to main's log.
import { constants, setPriority } from 'node:os';
import type { AnalyzerMessage } from '../main/analysis/analyzer';
import { replaceLogSinks } from '../main/util/logger';
import { analyzerPort } from './analyze-core';

// Background work, like the tools it starts (ADR-234): reading their output waits for idle time.
// On Linux this is the main thread's; the threads it starts, and its children, inherit it.
try {
  setPriority(constants.priority.PRIORITY_LOW);
} catch {
  // not permitted: normal priority
}
// Main writes these lines where its own go; not to stderr here too. Main takes up to 4,000
// characters a line.
replaceLogSinks((line) => {
  process.parentPort.postMessage({ log: line.slice(0, 4000) });
});
const take = analyzerPort((m) => {
  process.parentPort.postMessage(m);
});
process.parentPort.on('message', (e) => {
  take(e.data as AnalyzerMessage);
});
