import { homedir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { hostileLog } from '../../../tests/fixtures/hostile';
import { addLogSink, logger, redact } from './logger';

describe('redact', () => {
  it.each([
    ['Authorization: Bearer abc.def.ghi123', 'abc.def.ghi123'],
    ['{"access_token":"tok_12345678"}', 'tok_12345678'],
    ['refresh_token=r-secret-value&x=1', 'r-secret-value'],
    ['Cookie: SID=abcdef; HSID=xyz', 'SID=abcdef'],
    ['http://192.168.1.4:8080/#t=0123456789abcdef', '0123456789abcdef'],
    ['client_secret: s3cr3t', 's3cr3t'],
    ['Authorization: Basic dXNlcjpwYXNzd29yZA==', 'dXNlcjpwYXNzd29yZA'],
    ['{"headers":{"Cookie":"SID=abc123secret; HSID=x"}}', 'abc123secret'],
    ['{"Authorization":"Basic dXNlcjpwYXNzd29yZA=="}', 'dXNlcjpwYXNzd29yZA'],
    ['set-cookie: VISITOR=v1sitor-id; Path=/', 'v1sitor-id'],
  ])('strips secrets from %s', (input, secret) => {
    expect(redact(input)).not.toContain(secret);
  });

  it('drops sensitive keys from logged objects before serializing', () => {
    const lines: string[] = [];
    addLogSink((l) => lines.push(l));
    logger('t').info('request', {
      url: 'https://api.example.com/v1/me',
      headers: {
        Authorization: 'Basic dXNlcjpwYXNzd29yZA==',
        Cookie: 'SID=abc123secret',
        Accept: 'json',
      },
      nested: [{ refreshToken: 'AQC-secret' }],
    });
    const out = lines.join('\n');
    for (const s of ['dXNlcjpw', 'abc123secret', 'AQC-secret']) expect(out).not.toContain(s);
    expect(out).toContain('"Accept":"json"');
  });

  it('replaces the home directory', () => {
    expect(redact(`${homedir()}/Music/a.mp3`)).toBe('~/Music/a.mp3');
    // Only the whole folder: a sibling whose name starts the same is another user's.
    expect(redact(`${homedir()}x/a.mp3`)).not.toContain('~');
  });

  it('holds against a hostile tool log (phase-2 §2.7)', () => {
    const { lines, secrets, kept } = hostileLog(homedir(), userInfo().username);
    const out = redact(lines.join('\n'));
    for (const s of secrets) expect(out).not.toContain(s);
    for (const k of kept) expect(out).toContain(k);
    // Line by line too: the job log redacts each line as it arrives.
    const each = lines.map(redact).join('\n');
    for (const s of secrets) expect(each).not.toContain(s);
  });

  it('takes linear time on long hostile lines (security.md threat 17)', () => {
    // Each of these took seconds when a repeat before a fixed text was unbounded.
    const n = 64 * 1024;
    for (const unit of ['x-', '/', '\\', '__Secure-', 'a', 'a-', 'http://', 'a.', '?&']) {
      const line = `[info] x: ${unit.repeat(Math.ceil(n / unit.length))}`;
      const start = performance.now();
      redact(line);
      expect(performance.now() - start, unit).toBeLessThan(300);
    }
  });
});
