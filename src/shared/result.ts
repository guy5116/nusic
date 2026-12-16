import { z } from 'zod';

/** A failure that is safe to show: `detail` never carries stacks or paths outside the library. */
export interface AppError {
  code: string;
  messageKey: string;
  detail?: string;
}

export type Result<T, E = AppError> = { ok: true; value: T } | { ok: false; error: E };

export const AppErrorSchema = z.object({
  code: z.string(),
  messageKey: z.string(),
  detail: z.string().optional(),
});

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err(code: string, messageKey = `error.${code}`, detail?: string): Result<never> {
  return {
    ok: false,
    error: detail === undefined ? { code, messageKey } : { code, messageKey, detail },
  };
}
