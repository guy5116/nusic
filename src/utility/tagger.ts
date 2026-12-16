// Tagger utility process (architecture.md §1, ADR-009): taglib-wasm writes tags here, never in
// main. One write at a time; main validates every reply and closes the process after 60 s idle.
import type { TagJob } from '../main/tags/taglib-tag-writer';
import { writeTags } from './tag-core';

let queue = Promise.resolve();
process.parentPort.on('message', (e) => {
  const job = e.data as TagJob;
  queue = queue
    .then(async () => {
      process.parentPort.postMessage({ id: job.id, error: await writeTags(job) });
    })
    .catch(() => undefined); // never stall the writes behind it; main times this one out
});
