// "Copy debug report" (phase-2 §2.7, ADR-148): one failed download or look-up as text someone
// can help with: the app's and tools' versions, the commands it ran, and its last log lines.
// Main builds it and puts it on the clipboard; the renderer never sees it, and nothing is sent
// anywhere. All of it goes through the logger's redaction, so it holds what the log may hold.
// It is for whoever helps, like the log itself, so it is English and not translated.
import { LOG_KEPT } from '../../shared/downloads';
import type { ToolsStatus } from '../../shared/tools';
import { redact } from '../util/logger';

export interface AppAbout {
  name: string;
  version: string;
  flavor: string;
  electron: string;
  chrome: string;
  node: string;
  platform: string;
  arch: string;
}

export interface ReportInput {
  app: AppAbout;
  tools: ToolsStatus['tools'];
  /** What failed: a queued download, or a link looked up for the import sheet. */
  subject: {
    kind: 'download' | 'look-up';
    url: string;
    site: string;
    status: string;
    error: string | null;
    attempts: number | null;
  };
  /** Each tool run as `[tool, ...args]`. */
  commands: readonly (readonly string[])[];
  lines: readonly string[];
  now: number;
}

/** An argument as a POSIX shell would need it quoted, so a command reads back as it ran. */
const quote = (a: string): string =>
  /^[\w@%+=:,./~-]+$/u.test(a) ? a : `'${a.replaceAll("'", "'\\''")}'`;

/** The report's heading and versions, the app's and each tool's. */
function versions(app: AppAbout, tools: ToolsStatus['tools'], now: number): string[] {
  return [
    `${app.name} debug report, ${new Date(now).toISOString()}`,
    '',
    'Versions',
    `  ${app.name} ${app.version} (${app.flavor}) on ${app.platform} ${app.arch}`,
    `  Electron ${app.electron}, Chromium ${app.chrome}, Node ${app.node}`,
    ...tools
      .flatMap((t) => t.binaries)
      .map(
        (b) => `  ${b.binary} ${b.found ? `${b.found.version} (${b.found.origin})` : 'not found'}`,
      ),
  ];
}

export function debugReport(r: ReportInput): string {
  const { app, subject: s } = r;
  const lines = r.lines.slice(-LOG_KEPT);
  const text = [
    ...versions(app, r.tools, r.now),
    '',
    s.kind === 'download' ? 'Download' : 'Look-up',
    `  Link: ${s.url}`,
    `  Site: ${s.site}`,
    `  Status: ${s.status}${s.error ? `, ${s.error}` : ''}`,
    ...(s.attempts === null ? [] : [`  Attempts: ${String(s.attempts)}`]),
    '',
    'Commands',
    ...(r.commands.length > 0
      ? r.commands.map((c) => `  ${c.map(quote).join(' ')}`)
      : ['  (none recorded)']),
    '',
    `Log, last ${String(lines.length)} lines`,
    ...lines,
    '',
  ].join('\n');
  return redact(text);
}

export interface DiagnosticsInput {
  app: AppAbout;
  tools: ToolsStatus['tools'];
  /** `[label, value]` pairs: the secrets backend, database and library facts. */
  facts: readonly (readonly [string, string | number])[];
  /** The newest warnings and errors logged this session, already redacted. */
  errors: readonly string[];
  now: number;
}

/** Diagnostics' "Copy debug report" (phase-5 §5.7): the page as text, redacted again whole. */
export function diagnosticsReport(r: DiagnosticsInput): string {
  const text = [
    ...versions(r.app, r.tools, r.now),
    // Managed installs and whether they passed this session's check (ADR-029).
    ...r.tools.flatMap((t) =>
      t.managed ? [`  ${t.install} ${t.managed.version} (managed): ${t.managed.health}`] : [],
    ),
    '',
    'Facts',
    ...r.facts.map(([k, v]) => `  ${k}: ${String(v)}`),
    '',
    `Recent warnings and errors (${String(r.errors.length)})`,
    ...(r.errors.length > 0 ? r.errors : ['  (none this session)']),
    '',
  ].join('\n');
  return redact(text);
}
