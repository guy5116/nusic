import { homedir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { hostileLog } from '../../../tests/fixtures/hostile';
import { LOG_KEPT } from '../../shared/downloads';
import type { ToolsStatus } from '../../shared/tools';
import { debugReport, diagnosticsReport, type ReportInput } from './report';

const home = homedir();
const app = {
  name: 'Nusic',
  version: '0.0.1',
  flavor: 'e2e',
  electron: '45.0.0',
  chrome: '144.0',
  node: '24.0.0',
  platform: 'linux',
  arch: 'x64',
};
const tools = [
  {
    binaries: [
      { binary: 'yt-dlp', found: { path: `${home}/x`, origin: 'managed', version: '2026.12.12' } },
      { binary: 'deno', found: null },
    ],
  },
] as unknown as ToolsStatus['tools'];

function input(o: Partial<ReportInput> = {}): ReportInput {
  return {
    app,
    tools,
    subject: {
      kind: 'download',
      url: 'https://archive.org/details/nusic-forbidden',
      site: 'internet-archive',
      status: 'failed',
      error: 'HTTP_403',
      attempts: 1,
    },
    commands: [['yt-dlp', '-J', '--', 'https://archive.org/details/nusic-forbidden']],
    lines: ['ERROR: unable to download video data: HTTP Error 403: Forbidden'],
    now: Date.UTC(2026, 11, 16),
    ...o,
  };
}

describe('the debug report (phase-2 §2.7)', () => {
  it('has the versions, the job, its commands and its log', () => {
    expect(debugReport(input())).toBe(
      [
        'Nusic debug report, 2026-12-16T00:00:00.000Z',
        '',
        'Versions',
        '  Nusic 0.0.1 (e2e) on linux x64',
        '  Electron 45.0.0, Chromium 144.0, Node 24.0.0',
        '  yt-dlp 2026.12.12 (managed)',
        '  deno not found',
        '',
        'Download',
        '  Link: https://archive.org/details/nusic-forbidden',
        '  Site: internet-archive',
        '  Status: failed, HTTP_403',
        '  Attempts: 1',
        '',
        'Commands',
        '  yt-dlp -J -- https://archive.org/details/nusic-forbidden',
        '',
        'Log, last 1 lines',
        'ERROR: unable to download video data: HTTP Error 403: Forbidden',
        '',
      ].join('\n'),
    );
  });

  it('keeps only the last 200 log lines, and quotes arguments as a shell would', () => {
    const report = debugReport(
      input({
        lines: Array.from({ length: LOG_KEPT + 5 }, (_, i) => `line ${String(i)}`),
        commands: [['yt-dlp', '--progress-template', 'download:NUSIC_PROGRESS %(progress)j']],
      }),
    );
    expect(report).toContain(`Log, last ${String(LOG_KEPT)} lines\nline 5\n`);
    expect(report).not.toContain('line 4\n');
    expect(report).toContain("  yt-dlp --progress-template 'download:NUSIC_PROGRESS %(progress)j'");
  });

  it('holds against a hostile log, hostile arguments and a link with a token', () => {
    const { lines, secrets, kept } = hostileLog(home, userInfo().username);
    const report = debugReport(
      input({
        subject: {
          kind: 'look-up',
          url: 'https://cdn.example.net/a.mp3?Signature=cdnSignatureSecret',
          site: 'other',
          status: 'failed',
          error: 'HTTP_403',
          attempts: null,
        },
        commands: [
          [
            'yt-dlp',
            '--cookies',
            `${home}/Downloads/yt-cookies.txt`,
            '--paths',
            `${home}/.config/Nusic/staging/01JNUSIC`,
            '--cookies-from-browser',
            `firefox:${home}/.mozilla/firefox/ab12.default`,
            '--',
            'https://rr4---sn-4g5e6nzz.googlevideo.com/videoplayback?ip=203.0.113.7&sig=AJfQdSswRQIhSigSecret',
          ],
        ],
        lines,
      }),
    );
    for (const s of [...secrets, 'ab12.default']) expect(report).not.toContain(s);
    for (const k of kept) expect(report).toContain(k);
    // Quoted on Windows, where the raw path held backslashes before the home folder became ~.
    expect(report).toMatch(/--paths '?~\/\.config\/Nusic\/staging\/01JNUSIC/);
    expect(report).toContain('Link: https://cdn.example.net/a.mp3?[redacted]');
  });
});

describe("Diagnostics' report (phase-5 §5.7)", () => {
  it('has the versions, the facts and recent errors, redacted again whole', () => {
    const report = diagnosticsReport({
      app,
      tools,
      facts: [
        ['Secrets', 'libsecret'],
        ['Database', `${home}/.config/Nusic/library.sqlite`],
      ],
      errors: [`ERROR [x] failed: Authorization: Bearer abcdef1234567890 in ${home}/a`],
      now: Date.UTC(2026, 11, 16),
    });
    expect(report).toContain('  yt-dlp 2026.12.12 (managed)');
    expect(report).toContain('  Secrets: libsecret');
    expect(report).toContain('Recent warnings and errors (1)');
    expect(report).not.toContain(home);
    expect(report).not.toContain('abcdef1234567890');
    expect(diagnosticsReport({ app, tools, facts: [], errors: [], now: 0 })).toContain(
      '(none this session)',
    );
  });
});
