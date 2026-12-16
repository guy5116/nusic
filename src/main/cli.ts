// argv → commands (architecture.md §5, security.md threat 10). Pure, so it is easy to test.
import type { CommandOrigin } from '../shared/commands';
import { SCHEME_DEEPLINK } from '../shared/constants';

export interface CliAction {
  id: string;
  args: Record<string, unknown>;
  origin: CommandOrigin;
}

const MAX_DEEPLINK = 4096;

/** `nusic://import?url=…` → import.openSheet. Anything else is ignored. */
export function parseDeepLink(raw: string): CliAction[] {
  if (raw.length > MAX_DEEPLINK) return [];
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return [];
  }
  if (url.protocol !== `${SCHEME_DEEPLINK}:`) return [];
  const action = (url.host || url.pathname.replace(/^\/+/, '')).toLowerCase();
  if (action !== 'import') return [];
  const target = url.searchParams.get('url');
  return [{ id: 'import.openSheet', args: target ? { url: target } : {}, origin: 'deeplink' }];
}

const flagCommands: Record<string, string> = {
  '--toggle': 'playback.toggle',
  '--next': 'queue.next',
  '--prev': 'queue.previous',
  '--show': 'window.show',
};

/**
 * Parses a full argv. Unknown tokens (Chromium switches, the app path) are ignored.
 * If any argument is a nusic:// URL, every other argument is ignored.
 */
export function parseArgv(argv: readonly string[]): CliAction[] {
  const deep = argv.find((a) => a.toLowerCase().startsWith(`${SCHEME_DEEPLINK}:`));
  if (deep !== undefined) return parseDeepLink(deep);

  const actions: CliAction[] = [];
  for (let i = 1; i < argv.length; i++) {
    const token = argv[i] ?? '';
    if (token === '--') break;
    const simple = flagCommands[token];
    if (simple) {
      actions.push({ id: simple, args: {}, origin: 'cli' });
      continue;
    }
    const value = argv[i + 1];
    if (token === '--add' && value !== undefined) {
      actions.push({ id: 'import.openSheet', args: { url: value }, origin: 'cli' });
      i++;
    } else if (token === '--play' && value !== undefined) {
      actions.push({ id: 'library.play', args: { query: value }, origin: 'cli' });
      i++;
    }
  }
  return actions;
}
