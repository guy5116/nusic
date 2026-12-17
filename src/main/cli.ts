// argv, deep links and the clipboard → commands (architecture.md §5, phase-5 §5.3, security.md
// threat 10). Pure, so it is easy to test. All of it comes from outside: every value is checked
// before it becomes a command, and a deep link can only ever open the import sheet.
import { resolve } from 'node:path';
import { z } from 'zod';
import type { CommandOrigin } from '../shared/commands';
import { SCHEME_DEEPLINK } from '../shared/constants';
import { URL_MAX } from '../shared/import';
import { screenUrl } from './net/screen';

export interface CliAction {
  id: string;
  args: Record<string, unknown>;
  origin: CommandOrigin;
}

const MAX_DEEPLINK = 4096;

/**
 * Whitespace, control characters, invisible format characters (bidi overrides, zero-width
 * joiners) and U+FFFD from a broken percent-encoding: a link carrying one could display as
 * another site in the sheet, or isn't the link it claims to be (ADR-331).
 */
const UNSAFE_CHARS = /[\s\p{Cc}\p{Cf}\p{Co}\p{Cs}\p{Zl}\p{Zp}\uFFFD]/u;

/** A link the import sheet may show: http(s), no credentials, nothing that hides or spoofs. */
export const SafeLinkSchema = z
  .string()
  .min(1)
  .max(URL_MAX)
  .refine((u) => !UNSAFE_CHARS.test(u) && screenUrl(u, true).ok);

/** `nusic://import` with at most one `url` parameter, and nothing else. */
const DeepLinkSchema = z.strictObject({ url: SafeLinkSchema.optional() });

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
  // `nusic://import` or `nusic:import`; no path below it, no user, port or fragment.
  const action = (url.host || url.pathname).toLowerCase();
  const below = url.host ? url.pathname : '';
  if (action !== 'import' || (below !== '' && below !== '/')) return [];
  if (url.username || url.password || url.port || url.hash) return [];
  const params = [...url.searchParams];
  if (new Set(params.map(([k]) => k)).size !== params.length) return [];
  const parsed = DeepLinkSchema.safeParse(Object.fromEntries(params));
  if (!parsed.success) return [];
  const { url: target } = parsed.data;
  return [{ id: 'import.openSheet', args: target ? { url: target } : {}, origin: 'deeplink' }];
}

/**
 * The clipboard check (ADR-336): the link to offer when the clipboard holds just one, and it
 * changed since `last`. Never resolved here; the import sheet shows it waiting.
 */
export function clipboardLink(text: string, last: string | null): string | null {
  const link = text.trim();
  return text !== last && SafeLinkSchema.safeParse(link).success ? link : null;
}

const flagCommands: Record<string, string> = {
  '--toggle': 'playback.toggle',
  '--next': 'queue.next',
  '--prev': 'queue.previous',
  '--show': 'window.show',
};

/**
 * The arguments Nusic reads: those before `--`. Null when any argument is a nusic:// URL, which
 * then is the only thing read (security.md threat 10).
 */
function ownArgs(argv: readonly string[]): readonly string[] | null {
  if (argv.some((a) => a.toLowerCase().startsWith(`${SCHEME_DEEPLINK}:`))) return null;
  const end = argv.indexOf('--', 1);
  return end === -1 ? argv : argv.slice(0, end);
}

/**
 * The argv a second launch sends as single-instance data, in its own order (ADR-330). Chromium's
 * forwarded copy moves switches ahead of their values. Null when it isn't a plausible argv.
 */
const SentSchema = z.object({
  argv: z
    .array(z.string().max(MAX_DEEPLINK * 8))
    .min(1)
    .max(256),
});
export function sentArgv(data: unknown): string[] | null {
  const r = SentSchema.safeParse(data);
  return r.success ? r.data.argv : null;
}

/** `--status` asks what is playing; it never starts Nusic or raises its window (ADR-332). */
export function wantsStatus(argv: readonly string[]): boolean {
  return ownArgs(argv)?.includes('--status', 1) ?? false;
}

/** `--safe-mode` starts with the default theme, no custom CSS and integrations off (6.4). */
export function wantsSafeMode(argv: readonly string[]): boolean {
  return ownArgs(argv)?.includes(SAFE_MODE, 1) ?? false;
}
const SAFE_MODE = '--safe-mode';

/**
 * The arguments to restart with, in safe mode or out of it: these, `--safe-mode` added or not, and
 * no deep link (it was handled, and one would make `--safe-mode` ignored).
 */
export function relaunchArgs(argv: readonly string[], safe: boolean): string[] {
  const args = argv
    .slice(1)
    .filter((a) => a !== SAFE_MODE && !a.toLowerCase().startsWith(`${SCHEME_DEEPLINK}:`));
  if (safe) {
    const end = args.indexOf('--');
    args.splice(end === -1 ? args.length : end, 0, SAFE_MODE);
  }
  return args;
}

/**
 * Whether a second launch that leads to no command raises the window (phase-5 §5.1). Never for
 * `--status`, nor for a deep link: one that is refused does nothing at all (ADR-331).
 */
export function raisesWindow(argv: readonly string[]): boolean {
  const own = ownArgs(argv);
  return own !== null && !own.includes('--status', 1);
}

/**
 * Parses a full argv. Unknown tokens (Chromium switches, the app path) are ignored. A relative
 * `--import` path is resolved against `cwd`, the directory the command ran in.
 */
export function parseArgv(argv: readonly string[], cwd = ''): CliAction[] {
  const own = ownArgs(argv);
  if (own === null) {
    const deep = argv.find((a) => a.toLowerCase().startsWith(`${SCHEME_DEEPLINK}:`)) ?? '';
    return parseDeepLink(deep);
  }

  const actions: CliAction[] = [];
  for (let i = 1; i < own.length; i++) {
    const token = own[i] ?? '';
    const simple = flagCommands[token];
    if (simple) {
      actions.push({ id: simple, args: {}, origin: 'cli' });
      continue;
    }
    const value = own[i + 1];
    if (value === undefined) continue;
    if (token === '--add') {
      if (SafeLinkSchema.safeParse(value).success)
        actions.push({ id: 'import.openSheet', args: { url: value }, origin: 'cli' });
      i++;
    } else if (token === '--play') {
      actions.push({ id: 'library.play', args: { query: value }, origin: 'cli' });
      i++;
    } else if (token === '--import') {
      actions.push({ id: 'import.chooseFile', args: { path: resolve(cwd, value) }, origin: 'cli' });
      i++;
    }
  }
  return actions;
}
