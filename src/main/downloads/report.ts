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

export function debugReport(r: ReportInput): string {
  const { app, subject: s } = r;
  const lines = r.lines.slice(-LOG_KEPT);
  const tools = r.tools.flatMap((t) => t.binaries);
  const text = [
    `${app.name} debug report, ${new Date(r.now).toISOString()}`,
    '',
    'Versions',
    `  ${app.name} ${app.version} (${app.flavor}) on ${app.platform} ${app.arch}`,
    `  Electron ${app.electron}, Chromium ${app.chrome}, Node ${app.node}`,
    ...tools.map(
      (b) => `  ${b.binary} ${b.found ? `${b.found.version} (${b.found.origin})` : 'not found'}`,
    ),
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
