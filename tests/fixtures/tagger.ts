// The tagger utility run inside the test's own process: what utilityProcess.fork gives the app,
// with the same messages. The E2E tests run the real utility process.
import { fork, type ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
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
        const reply = await writeTags(copy);
        if (alive) events.emit('message', reply);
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

/**
 * The tagger in its own process, which a test may SIGKILL mid-write (phase-4 fault injection).
 * Resolves once taglib-wasm's module is loaded and it takes jobs.
 */
export async function forkedTagger(): Promise<ChildProcess> {
  const child = fork(join(import.meta.dirname, 'tagger-child.ts'), [], {
    execArgv: ['--import', 'tsx'],
    serialization: 'advanced', // Uint8Array pictures, as utilityProcess passes them
    stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
  });
  await new Promise<void>((resolve, reject) => {
    child.once('message', () => {
      resolve();
    });
    child.once('exit', (code) => {
      reject(new Error(`the forked tagger exited (${String(code)})`));
    });
  });
  return child;
}
