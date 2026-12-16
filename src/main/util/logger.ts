// Redacting logger (security.md §5). File output and rotation are attached at startup.
import { homedir } from 'node:os';

type Level = 'debug' | 'info' | 'warn' | 'error';
type Sink = (line: string) => void;

const sinks: Sink[] = [
  (line) => {
    if (!process.env.VITEST) process.stderr.write(`${line}\n`);
  },
];

const home = homedir();
// Each value pattern runs to the end of the value, so multi-word credentials ("Basic xyz",
// "SID=a; HSID=b") are removed whole. The optional quotes match JSON-serialized objects too.
const patterns: [RegExp, string][] = [
  [/(authorization["']?\s*[:=]\s*["']?)[^"'\n]+/gi, '$1[redacted]'],
  [/\b(bearer|basic)\s+[A-Za-z0-9._~+/=-]{8,}/gi, '$1 [redacted]'],
  [
    /((?:access|refresh|id)_token|token|secret|password|api_?key|client_secret|code_verifier|session)(["']?\s*[:=]\s*["']?)[^\s&"',;]+/gi,
    '$1$2[redacted]',
  ],
  [/((?:set-)?cookie["']?\s*[:=]\s*["']?)[^"\n]+/gi, '$1[redacted]'],
  [/([?&#](?:t|token|code|state|key)=)[^&\s#]+/gi, '$1[redacted]'],
];

/** Object keys whose values never reach a log, whatever their shape. */
const SENSITIVE_KEY =
  /authorization|cookie|token|secret|password|passphrase|api_?key|code_verifier|session|credential/i;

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

/** Strips tokens, cookies, Authorization headers and the home directory. */
export function redact(text: string): string {
  let out = text;
  for (const [re, rep] of patterns) out = out.replace(re, rep);
  if (home.length > 1) out = out.split(home).join('~');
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

function write(level: Level, scope: string, parts: unknown[]): void {
  const line = redact(
    `${new Date().toISOString()} ${level.toUpperCase()} [${scope}] ${parts.map(fmt).join(' ')}`,
  );
  for (const sink of sinks) sink(line);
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
