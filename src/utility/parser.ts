// Parser utility process (phase-3 §3.1, architecture.md §1): reads one playlist file or pasted
// list and answers with what it holds, so a hostile file can hang or crash only this process,
// never main. One job per process; main validates the answer and kills the process after it.
import { runParseJob, type ParseJob, type ParseResult } from '../main/import/formats';

process.parentPort.once('message', (e) => {
  const reply = (r: ParseResult): void => {
    process.parentPort.postMessage(r);
  };
  runParseJob(e.data as ParseJob).then(reply, () => {
    reply({ ok: false, error: 'IMPORT_FILE_MALFORMED' });
  });
});
