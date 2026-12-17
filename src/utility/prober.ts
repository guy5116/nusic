// Prober utility process (phase-4 §4.8, ADR-291): reads where library files' audio frames are,
// an MP3's seek header and audio hashes, so a hostile file can hang or crash only this process,
// never main. One job per process; main validates every answer and kills it when done.
import { runProbeJob, type ProbeJob } from './probe-core';

process.parentPort.once('message', (e) => {
  void runProbeJob(e.data as ProbeJob, (r) => {
    process.parentPort.postMessage(r);
  }).finally(() => {
    process.parentPort.postMessage({ done: true });
  });
});
