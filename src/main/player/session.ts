// Player session files (architecture.md §8): the queue is saved on every change, the deck
// (position, volume) on every engine report. Two files so the 5-second position save does not
// rewrite a large context.
import { mkdir, readFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { z } from 'zod';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';

const log = logger('session');

export interface JsonFile<T> {
  read(): Promise<T | null>;
  /** Saves atomically; writes that arrive while one is in flight collapse into the latest. */
  write(value: T): void;
  /** Resolves once nothing is waiting to be written. */
  flushed(): Promise<void>;
  /** A write is in flight or waiting. */
  readonly busy: boolean;
}

export function jsonFile<S extends z.ZodType>(path: string, schema: S): JsonFile<z.output<S>> {
  let pending: { value: z.output<S> } | null = null;
  let running: Promise<void> | null = null;

  const drain = async (): Promise<void> => {
    while (pending) {
      const { value } = pending;
      pending = null;
      try {
        await mkdir(dirname(path), { recursive: true });
        await writeFileAtomic(path, JSON.stringify(value));
      } catch (e) {
        log.warn('session write failed', e);
      }
    }
    running = null; // same tick as the last check, so no write can slip between them
  };

  return {
    async read() {
      try {
        const parsed = schema.safeParse(JSON.parse(await readFile(path, 'utf8')));
        if (parsed.success) return parsed.data;
        log.warn('session file invalid; starting empty');
      } catch {
        // Missing or unreadable: a fresh session.
      }
      return null;
    },
    write(value) {
      pending = { value };
      running ??= drain();
    },
    flushed: () => running ?? Promise.resolve(),
    get busy() {
      return running !== null;
    },
  };
}
