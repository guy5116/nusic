// Main is the command dispatcher (architecture.md §5): validate args, check the origin's
// allowlist, then run locally or forward to the engine or UI.
import {
  commandById,
  originAllows,
  type CommandArgs,
  type CommandId,
  type CommandOrigin,
} from '../../shared/commands';
import { err, ok, type Result } from '../../shared/result';
import { logger } from '../util/logger';

const log = logger('commands');

type MainHandler = (args: unknown, origin: CommandOrigin) => unknown;
const mainHandlers = new Map<string, MainHandler>();

export function onMainCommand<Id extends CommandId>(
  id: Id,
  /**
   * May return a Result; a failed Result is passed back to the caller. `origin` has already
   * passed the allowlist; a handler checks it only for args one origin alone may give.
   */
  handler: (args: CommandArgs<Id>, origin: CommandOrigin) => unknown,
): void {
  mainHandlers.set(id, handler as MainHandler);
}

export interface DispatchTransport {
  /** Sends a command to a renderer; false when that window does not exist. */
  forward(target: 'engine' | 'ui', id: string, args: unknown): boolean;
  /** Creates or shows the UI window and resolves once it can receive commands. */
  showUi(): Promise<boolean>;
}

let transport: DispatchTransport | undefined;
export function setDispatchTransport(t: DispatchTransport): void {
  transport = t;
}

/** The origins a renderer may claim: commands from the main window itself. */
const IN_WINDOW: ReadonlySet<CommandOrigin> = new Set(['palette', 'keybinding', 'menu']);

// Deep links are rate limited (security.md threat 10): at most 3 in any 10 s window.
const deeplinkTimes: number[] = [];
function deeplinkAllowed(now: number): boolean {
  while (deeplinkTimes.length && now - (deeplinkTimes[0] ?? 0) > 10_000) deeplinkTimes.shift();
  if (deeplinkTimes.length >= 3) return false;
  deeplinkTimes.push(now);
  return true;
}

function isFailure(r: unknown): r is Result<never> & { ok: false } {
  return typeof r === 'object' && r !== null && 'ok' in r && r.ok === false;
}

/**
 * Runs a command from any origin. A handler that throws or rejects is a failed Result, logged, as
 * the IPC router does: the tray, global shortcuts, the CLI and the remote call `void dispatch(…)`,
 * and a rejection there would end the app (ADR-581).
 */
export async function dispatch(
  id: string,
  args: unknown,
  origin: CommandOrigin,
  now = Date.now(),
): Promise<Result<Record<string, never>>> {
  try {
    return await run(id, args, origin, now);
  } catch (e) {
    log.error('command failed', id, origin, e);
    return err('INTERNAL', 'error.internal');
  }
}

async function run(
  id: string,
  args: unknown,
  origin: CommandOrigin,
  now: number,
): Promise<Result<Record<string, never>>> {
  const def = commandById.get(id);
  if (!def) return err('CMD_UNKNOWN', 'error.cmd.unknown');
  if (!originAllows(origin, id)) {
    log.warn('origin not allowed', origin, id);
    return err('CMD_FORBIDDEN', 'error.cmd.forbidden');
  }
  if (origin === 'deeplink' && !deeplinkAllowed(now))
    return err('CMD_RATE_LIMITED', 'error.cmd.rateLimited');
  const parsed = def.args.safeParse(args ?? {});
  if (!parsed.success) return err('CMD_INVALID_ARGS', 'error.cmd.invalidArgs');
  // From outside the window it is shown first, even from the tray or minimized: a sheet or draft
  // in a hidden window is lost (§5.3). The window's own commands find it in front.
  if (def.needsVisibleUi && !IN_WINDOW.has(origin)) await transport?.showUi();

  switch (def.target) {
    case 'main': {
      const handler = mainHandlers.get(id);
      if (!handler) return err('CMD_NO_HANDLER', 'error.cmd.noHandler');
      const r: unknown = await handler(parsed.data, origin);
      return isFailure(r) ? r : ok({});
    }
    case 'engine':
      return transport?.forward('engine', id, parsed.data)
        ? ok({})
        : err('ENGINE_UNAVAILABLE', 'error.engine.unavailable');
    case 'ui': {
      if (transport?.forward('ui', id, parsed.data)) return ok({});
      if (
        def.needsVisibleUi &&
        (await transport?.showUi()) &&
        transport?.forward('ui', id, parsed.data)
      )
        return ok({});
      log.info('dropped ui command without a window', id);
      return err('UI_UNAVAILABLE', 'error.ui.unavailable');
    }
  }
}
