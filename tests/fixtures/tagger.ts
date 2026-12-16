// The tagger utility run inside the test's own process: what utilityProcess.fork gives the app,
// with the same messages. The E2E tests run the real utility process.
import { EventEmitter } from 'node:events';
import type { TaggerChild } from '../../src/main/tags/taglib-tag-writer';
import { writeTags } from '../../src/utility/tag-core';

export function inProcessTagger(): TaggerChild {
  const events = new EventEmitter();
  let alive = true;
  let queue = Promise.resolve();
  return {
    postMessage(job) {
      const copy = structuredClone(job); // as the real postMessage does
      queue = queue.then(async () => {
        const error = await writeTags(copy);
        if (alive) events.emit('message', { id: copy.id, error });
      });
    },
    on(event: 'message' | 'exit', listener: (x: never) => void) {
      events.on(event, listener as (x: unknown) => void);
      return events;
    },
    kill() {
      if (alive) {
        alive = false;
        setImmediate(() => events.emit('exit', 0));
      }
      return true;
    },
  };
}
