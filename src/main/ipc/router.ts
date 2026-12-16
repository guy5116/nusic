// Typed IPC router (architecture.md §4): sender check → zod parse → handler → sanitized Result.
import { ipcMain, type WebContents } from 'electron';
import type { z } from 'zod';
import {
  EVENT_CHANNEL,
  events,
  requests,
  type EventName,
  type EventPayload,
  type RequestChannel,
  type RequestOutput,
  type Requests,
} from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import type { WindowKind } from '../../shared/windows';
import { logger } from '../util/logger';
import { allWindows, kindOf } from '../windows/registry';
import { allowedOrigins } from '../security/origins';

const log = logger('ipc');

export interface SenderInfo {
  /** False for subframes (e.g. the visualizer iframe), which never get IPC. */
  isMainFrame: boolean;
  origin: string;
  kind: WindowKind | undefined;
}

/** Pure sender validation, exported for tests. */
export function checkSender(
  sender: SenderInfo,
  channel: RequestChannel,
  allowed: ReadonlySet<string>,
): Result<WindowKind> {
  if (!sender.isMainFrame || !allowed.has(sender.origin) || sender.kind === undefined) {
    return err('IPC_FORBIDDEN', 'error.ipc.forbidden');
  }
  const windows: readonly WindowKind[] = requests[channel].windows;
  if (!windows.includes(sender.kind)) return err('IPC_FORBIDDEN', 'error.ipc.forbidden');
  return ok(sender.kind);
}

export function parseInput<C extends RequestChannel>(
  channel: C,
  raw: unknown,
): Result<z.output<Requests[C]['input']>> {
  const parsed = requests[channel].input.safeParse(raw);
  return parsed.success
    ? ok(parsed.data as z.output<Requests[C]['input']>)
    : err('IPC_INVALID', 'error.ipc.invalid');
}

export interface HandlerContext {
  kind: WindowKind;
  sender: WebContents;
}

export type Handlers = {
  [C in RequestChannel]: (
    input: z.output<Requests[C]['input']>,
    ctx: HandlerContext,
  ) => Promise<Result<RequestOutput<C>>> | Result<RequestOutput<C>>;
};

export function registerIpc(handlers: Handlers): void {
  for (const channel of Object.keys(requests) as RequestChannel[]) {
    ipcMain.handle(channel, async (event, raw: unknown) => {
      const frame = event.senderFrame;
      const sender = checkSender(
        {
          isMainFrame: frame?.parent === null,
          origin: frame?.origin ?? 'null',
          kind: kindOf(event.sender),
        },
        channel,
        allowedOrigins(),
      );
      if (!sender.ok) {
        log.warn('rejected', channel, 'from', frame?.origin ?? 'unknown');
        return sender;
      }
      const input = parseInput(channel, raw);
      if (!input.ok) return input;
      try {
        const handler = handlers[channel] as (i: unknown, c: HandlerContext) => unknown;
        return await handler(input.value, { kind: sender.value, sender: event.sender });
      } catch (e) {
        log.error('handler failed', channel, e);
        return err('INTERNAL', 'error.internal');
      }
    });
  }
}

/** Sends a validated event to every window allowed to receive it (or only `only`). */
export function emit<E extends EventName>(
  event: E,
  payload: EventPayload<E>,
  only?: readonly WindowKind[],
): void {
  const allowed: readonly WindowKind[] = events[event].windows;
  for (const [kind, win] of allWindows()) {
    if (!allowed.includes(kind) || (only && !only.includes(kind))) continue;
    win.webContents.send(EVENT_CHANNEL, event, payload);
  }
}
