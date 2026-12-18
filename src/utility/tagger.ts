// Tagger utility process (architecture.md §1, ADR-009): taglib-wasm writes tags here, never in
// main. One write at a time; main validates every reply and closes the process after 60 s idle.
import type { TaggerMessage } from '../main/tags/taglib-tag-writer';
import { taggerPort } from './tag-core';

const take = taggerPort((m) => {
  process.parentPort.postMessage(m);
});
process.parentPort.on('message', (e) => {
  take(e.data as TaggerMessage);
});
