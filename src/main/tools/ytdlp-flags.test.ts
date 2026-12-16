// The contract test in CI (rule 9): every flag Nusic passes is in the recorded `--help` of the
// release the tool manager installed when it was last recorded (`npm run test:net` checks the
// live binary; NUSIC_RECORD_HELP=1 refreshes the recording).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { helpFlags, YTDLP_FLAGS } from './ytdlp-flags';

const help = readFileSync(
  join(import.meta.dirname, '../../../tests/fixtures/ytdlp-help.txt'),
  'utf8',
);

describe('yt-dlp contract', () => {
  it('records which version it came from', () => {
    expect(help.split('\n', 1)[0]).toMatch(/^# yt-dlp \d{4}\.\d{2}\.\d{2}(\.\d+)? --help$/);
  });

  it('lists every flag Nusic uses', () => {
    const listed = helpFlags(help);
    expect(listed.size).toBeGreaterThan(200);
    expect(YTDLP_FLAGS.filter((f) => !listed.has(f))).toEqual([]);
  });

  it('does not list the deprecated aliases the runner must avoid (ytdlp-runner.md §1)', () => {
    expect(helpFlags(help).has('--playlist-end')).toBe(false);
  });

  it('reads short and long forms from option lines only', () => {
    const flags = helpFlags(
      'Usage: x\n    -J, --dump-single-json   Simulate\n    --no-mtime  Do not --fake\n',
    );
    expect([...flags]).toEqual(['-J', '--dump-single-json', '--no-mtime']);
  });
});
