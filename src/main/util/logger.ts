// Redacting logger (security.md §5). File output and rotation are attached at startup. The
// debug report (phase-2 §2.7) goes through the same `redact`.
import { homedir, userInfo } from 'node:os';
import { siteOf } from '../../shared/import';

type Level = 'debug' | 'info' | 'warn' | 'error';
type Sink = (line: string) => void;

/**
 * stderr can go away under Nusic (`nusic | less`, then quit less): its EPIPE arrives as an
 * 'error' event, which without a listener is an uncaught exception. Logging then stops there.
 */
let stderrOpen = true;
process.stderr.on('error', () => {
  stderrOpen = false;
});
const sinks: Sink[] = [
  (line) => {
    if (stderrOpen && !process.env.VITEST) process.stderr.write(`${line}\n`);
  },
];

/**
 * Logging never throws into its caller (ADR-581): a full disk, a log file another program holds or
 * a closed stderr loses that line in that sink, and nothing else. Callers log from catch blocks
 * and from the fatal handler itself.
 */
function toSinks(line: string): void {
  for (const sink of sinks) {
    try {
      sink(line);
    } catch {
      // dropped: there is nowhere left to say so
    }
  }
}

// Each value pattern runs to the end of the value, so multi-word credentials ("Basic xyz",
// "SID=a; HSID=b") are removed whole. The optional quotes match JSON-serialized objects too.
// Tool lines are site-controlled: every repeat before a fixed text is bounded, so a long line
// of "x-x-x…" or "////…" costs linear time, not quadratic (security.md threat 17).
const patterns: [RegExp, string][] = [
  [/(authorization["']?\s*[:=]\s*["']?)[^"'\n]+/gi, '$1[redacted]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  // ListenBrainz's scheme, `Authorization: Token <uuid>`, written without its header name.
  [/\b(token)\s+[A-Za-z0-9-]{20,}/gi, '$1 [redacted]'],
  // Last.fm's session key and request signature (form fields; `sk` only as a whole word).
  [/\b(sk|api_sig)(["']?\s*[:=]\s*["']?)[^\s&"',;]+/gi, '$1$2[redacted]'],
  [
    /((?:access|refresh|id)_token|token|secret|password|api[_-]?key|client_secret|code_verifier|session|visitor_?data|data_?sync_?id)(["']?\s*[:=]\s*["']?)[^\s&"',;]+/gi,
    '$1$2[redacted]',
  ],
  [/((?:set-)?cookie["']?\s*[:=]\s*["']?)[^"\n]+/gi, '$1[redacted]'],
  [/([?&#](?:t|token|code|state|key)=)[^&\s#]+/gi, '$1[redacted]'],
  // Anything that looks like an auth header: X-…-Auth, -Token, -Key, -Identity, -Visitor-Id,
  // and any dashed header ending in -Key, -Token, -Secret or -Auth (Ocp-Apim-Subscription-Key).
  [
    /\b(x-[\w-]{0,60}?(?:auth|token|key|identity|visitor|session)[\w-]{0,60}|(?:[a-z0-9]+-){1,6}(?:key|token|secret|auth))(["']?\s*:\s*["']?)[^"'\n]+/gi,
    '$1$2[redacted]',
  ],
  // YouTube's session cookies written bare, and a Netscape cookie file's lines.
  [
    /\b(SID|HSID|SSID|APISID|SAPISID|LOGIN_INFO|VISITOR_INFO1_LIVE|VISITOR_PRIVACY_METADATA|YSC|PREF|__Secure-[\w-]{1,80})=[^;\s"']+/g,
    '$1=[redacted]',
  ],
  [
    /^([^\t\n]*\t(?:TRUE|FALSE)\t[^\t\n]*\t(?:TRUE|FALSE)\t\d+\t[^\t\n]+\t)[^\n]*/gim,
    '$1[redacted]',
  ],
  // A cookie option's value when it names a file or a browser profile ("--cookies for the
  // authentication" in yt-dlp's own hint is left alone), bare or quoted: the debug report quotes
  // a Windows path for a POSIX shell ('\'' inside). The closing quote is optional, so an
  // unterminated value can't make the scan backtrack.
  [
    /(--cookies(?:-from-browser)?(?:=|\s+))('(?:[^']|'\\'')*'?|"[^"]*"?|[^\s"']*[\\/.:][^\s"']*)/gi,
    '$1[redacted]',
  ],
  // Credentials inside a URL (a proxy's user:password@).
  [/\b([a-z][\w+.-]{0,30}:\/\/)[^\s/@"'<>]+@/gi, '$1[redacted]@'],
];

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** Where a path segment ends. */
const END = String.raw`(?=[\\/\s"'<>:;,)\]}|]|$)`;
/** One separator, either way it leans, doubled as JSON escapes it (bounded: see `patterns`). */
const SEP = String.raw`[\\/]{1,4}`;
/** A path, whichever way its separators lean and doubled as JSON escapes them. */
const pathRe = (p: string, flags: string): RegExp => {
  const lead = /^[\\/]/.test(p) ? SEP : '';
  const parts = p
    .split(/[\\/]+/)
    .filter(Boolean)
    .map(escape);
  return new RegExp(lead + parts.join(SEP) + END, flags);
};
const home = homedir();
// Windows paths ignore case; elsewhere a home path is matched as it is.
const homeRe = home.length > 1 ? pathRe(home, process.platform === 'win32' ? 'gi' : 'g') : null;
let user = '';
try {
  user = userInfo().username;
} catch {
  // no user entry (some containers): the home path still goes
}
/** The user's name as a path segment, and its Windows 8.3 short form (LUCIAN~1). */
const userRe = user
  ? new RegExp(
      String.raw`(?<=[\\/])(?:${escape(user)}|${escape(user.replace(/[\s.]/g, '').slice(0, 6))}~\d+)` +
        END,
      'gi',
    )
  : null;

/** A URL anywhere in the text: after `url=`, in brackets, quoted. */
const URL_RE = /\b[a-z][\w+.-]{0,30}:\/\/[^\s"'<>()]+/gi;
/** What names the item on an import site; any other parameter (a PO token, a signature) goes. */
const ITEM_PARAM = /^(?:v|list|index)=/;

/**
 * A URL loses its query and fragment, except that a link to one of the sites Nusic imports
 * from keeps what names the item (a video ID, a playlist).
 */
function scrubUrl(url: string): string {
  const cut = url.search(/[?#]/);
  if (cut < 0) return url;
  const base = url.slice(0, cut);
  if (siteOf(url) === 'other') return `${base}?[redacted]`;
  const hash = url.indexOf('#', cut);
  const query = url[cut] === '?' ? url.slice(cut + 1, hash < 0 ? undefined : hash) : '';
  const kept = query
    .split('&')
    .filter(Boolean)
    .map((p) => (ITEM_PARAM.test(p) ? p : `${p.split('=')[0] ?? ''}=[redacted]`))
    .join('&');
  return `${base}${kept ? `?${kept}` : ''}${hash < 0 ? '' : '#[redacted]'}`;
}

/** One word of the text: a cookie file's path goes whole; a bare path loses its query. */
function scrubWord(word: string): string {
  if (/^[a-z][\w+.-]{0,30}:\/\//i.test(word)) return word; // scrubUrl's already
  if (/[\\/]/.test(word) && /cookie/i.test(word)) return '[cookie file]';
  const cut = word.indexOf('?');
  return word.startsWith('/') && cut > 0 ? `${word.slice(0, cut)}?[redacted]` : word;
}

/** Object keys whose values never reach a log, whatever their shape. */
const SENSITIVE_KEY =
  /authorization|cookie|token|secret|password|passphrase|api_?key|api_?sig|^sk$|code_verifier|session|credential/i;

/** Credential values main holds (scrobbling tokens, keys, sessions), removed in any shape. */
const knownSecrets = new Set<string>();

/**
 * Registers a credential's value: from now on it never reaches a log line, whatever surrounds it
 * (security.md §5). Values too short to be credentials are ignored.
 */
export function redactValue(secret: string): void {
  if (secret.length >= 8) knownSecrets.add(secret);
}

function scrub(v: unknown, depth = 0): unknown {
  if (v === null || typeof v !== 'object' || depth > 8) return v;
  if (Array.isArray(v)) return v.map((x: unknown) => scrub(x, depth + 1));
  return Object.fromEntries(
    Object.entries(v).map(([k, x]) => [
      k,
      SENSITIVE_KEY.test(k) ? '[redacted]' : scrub(x, depth + 1),
    ]),
  );
}

/**
 * Strips tokens, cookies and cookie files, auth headers, the query of a URL that isn't a public
 * link, the home directory (to `~`) and the user's name in other paths (security.md §5).
 */
export function redact(text: string): string {
  let out = text;
  for (const secret of knownSecrets) out = out.replaceAll(secret, '[redacted]');
  for (const [re, rep] of patterns) out = out.replace(re, rep);
  out = out.replace(URL_RE, scrubUrl).replace(/[^\s"'<>]+/g, scrubWord);
  if (homeRe) out = out.replace(homeRe, '~');
  if (userRe) out = out.replace(userRe, '<user>');
  return out;
}

function fmt(v: unknown): string {
  if (v instanceof Error) return `${v.name}: ${v.message}${v.stack ? `\n${v.stack}` : ''}`;
  if (typeof v === 'string') return v;
  try {
    return JSON.stringify(scrub(v));
  } catch {
    return String(v);
  }
}

/** The newest warnings and errors, redacted, for Diagnostics and its report (phase-5 §5.7). */
export const RECENT_KEPT = 50;
const recent: string[] = [];
export const recentProblems = (): string[] => [...recent];

function write(level: Level, scope: string, parts: unknown[]): void {
  let line: string;
  try {
    line = redact(
      `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${parts.map(fmt).join(' ')}`,
    );
  } catch {
    return; // a part whose formatting throws (a hostile getter): the line is dropped, not thrown
  }
  if (level === 'warn' || level === 'error') {
    recent.push(line);
    if (recent.length > RECENT_KEPT) recent.shift();
  }
  toSinks(line);
}

export interface Logger {
  debug(...parts: unknown[]): void;
  info(...parts: unknown[]): void;
  warn(...parts: unknown[]): void;
  error(...parts: unknown[]): void;
}

export function logger(scope: string): Logger {
  return {
    debug: (...p) => {
      if (process.env.NUSIC_DEBUG) write('debug', scope, p);
    },
    info: (...p) => {
      write('info', scope, p);
    },
    warn: (...p) => {
      write('warn', scope, p);
    },
    error: (...p) => {
      write('error', scope, p);
    },
  };
}

export function addLogSink(sink: Sink): void {
  sinks.push(sink);
}

/**
 * A line the analyzer utility logged (ADR-535): redacted again, and written where main's go;
 * its warnings and errors join Diagnostics' recent problems.
 */
export function relayLog(line: string): void {
  const out = redact(line);
  if (/^\S+ (WARN|ERROR) /.test(out)) {
    recent.push(out);
    if (recent.length > RECENT_KEPT) recent.shift();
  }
  toSinks(out);
}

/** Drops the default stderr sink: a utility process's lines go to main instead (ADR-535). */
export function replaceLogSinks(sink: Sink): void {
  sinks.splice(0, sinks.length, sink);
}
