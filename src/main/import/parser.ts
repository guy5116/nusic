// Main's side of the parser utility (phase-3 §3.1, ADR-150): one process per file or pasted list,
// killed once it answers, or when it takes too long or answers nonsense. Main checks the answer
// with zod and never parses the file itself.
import { z } from 'zod';
import { ParsedSchema, type Parsed } from '../../shared/playlist-import';
import { err, ok, type Result } from '../../shared/result';
import { logger } from '../util/logger';
import { PARSE_ERRORS, type ParseError, type ParseJob } from './formats';

const log = logger('import');

/** The utility as main sees it (Electron's UtilityProcess, or an in-process one in tests). */
export interface ParserChild {
  postMessage(job: ParseJob): void;
  on(event: 'message', listener: (message: unknown) => void): unknown;
  on(event: 'exit', listener: (code: number) => void): unknown;
  kill(): boolean;
}

const ReplySchema = z.union([
  z.object({ ok: z.literal(true), value: ParsedSchema }),
  z.object({ ok: z.literal(false), error: z.enum(PARSE_ERRORS) }),
]);

const MESSAGES: Record<ParseError, string> = {
  IMPORT_FILE_MALFORMED: 'error.importFile.malformed',
  IMPORT_FILE_UNSUPPORTED: 'error.importFile.unsupported',
  IMPORT_FILE_EMPTY: 'error.importFile.empty',
  IMPORT_FILE_TOO_LARGE: 'error.importFile.tooLarge',
  IMPORT_FILE_UNREADABLE: 'error.importFile.unreadable',
};

const failed = (): Result<never> => err('IMPORT_FILE_FAILED', 'error.importFile.failed');

export function createParser(
  spawn: () => ParserChild,
  timeoutMs = 30_000,
): (job: ParseJob) => Promise<Result<Parsed>> {
  return (job) =>
    new Promise((resolve) => {
      const child = spawn();
      let settled = false;
      const done = (r: Result<Parsed>): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        child.kill();
        resolve(r);
      };
      const timer = setTimeout(() => {
        log.warn('the parser took too long');
        done(err('IMPORT_FILE_TIMEOUT', 'error.importFile.timeout'));
      }, timeoutMs);
      child.on('message', (raw) => {
        const reply = ReplySchema.safeParse(raw);
        if (!reply.success) {
          log.warn('ignored a malformed parser reply');
          done(failed());
        } else if (reply.data.ok) done(ok(reply.data.value));
        else done(err(reply.data.error, MESSAGES[reply.data.error]));
      });
      child.on('exit', (code) => {
        if (!settled) log.warn('the parser exited without an answer', code);
        done(failed());
      });
      child.postMessage(job);
    });
}
