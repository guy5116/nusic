// Scanner utility process (architecture.md §1): one job per process. Main validates every
// message, writes the results and kills the process after `done`.
import type { ScanJob } from '../shared/scanner-protocol';
import { runJob } from './scan-core';

process.parentPort.once('message', (e) => {
  void runJob(e.data as ScanJob, (m) => {
    process.parentPort.postMessage(m);
  });
});
