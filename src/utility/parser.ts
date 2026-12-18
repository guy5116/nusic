// Parser utility process (phase-3 §3.1, §3.7, architecture.md §1): reads one playlist file, pasted
// list or listening-history file and answers with what it holds, so a hostile file can hang or
// crash only this process, never main. One job per process; main validates the answer and kills
// the process after it.
import { runHistoryJob } from '../main/history/files';
import { runParseJob, type ParseJob } from '../main/import/formats';

process.parentPort.once('message', (e) => {
  const job = e.data as ParseJob | { history: string };
  const run = 'history' in job ? runHistoryJob(job.history) : runParseJob(job);
  run.then(
    (r) => {
      process.parentPort.postMessage(r);
    },
    () => {
      process.parentPort.postMessage({ ok: false, error: 'IMPORT_FILE_MALFORMED' });
    },
  );
});
