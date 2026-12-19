import { homedir, userInfo } from 'node:os';
import { describe, expect, it } from 'vitest';
import { hostileLog } from '../../../tests/fixtures/hostile';
import { addLogSink, logger, RECENT_KEPT, recentProblems, redact, redactValue } from './logger';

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

  // Scrobbling credentials (phase-4 §4.9, ADR-300): ListenBrainz's token, Last.fm's key, secret,
  // signature and session, in the shapes they travel in.
  it.each([
    ['Authorization: Token 6d1c9a0e-2b7f-4c3a-9e15-0f2a7c4d8b31', '6d1c9a0e-2b7f'],
    ['sent Token 6d1c9a0e-2b7f-4c3a-9e15-0f2a7c4d8b31 to the service', '6d1c9a0e-2b7f'],
    [
      'method=track.scrobble&api_key=0123456789abcdef0123456789abcdef&sk=d580d57f32848f5dcf574d1ce18d78b2&api_sig=9e107d9d372bb6826bd81d3542a419d6',
      'd580d57f32848f5d',
    ],
    ['api_sig=9e107d9d372bb6826bd81d3542a419d6&format=json', '9e107d9d372bb682'],
    ['api_key=0123456789abcdef0123456789abcdef', '0123456789abcdef'],
    ['{"sk":"d580d57f32848f5dcf574d1ce18d78b2"}', 'd580d57f32848f5d'],
    ['https://www.last.fm/api/auth/?api_key=0123456789abcdef&token=tok-1234567890', 'tok-12345'],
  ])('strips scrobbling credentials from %s', (input, secret) => {
    expect(redact(input)).not.toContain(secret);
  });

  it('keeps words that only look like credential names', () => {
    expect(redact('disk: 5 GB free; task=scan')).toBe('disk: 5 GB free; task=scan');
    expect(redact('Token valid.')).toBe('Token valid.');
  });

  it('removes a registered credential wherever it appears', () => {
    const secret = 'fedcba9876543210fedcba9876543210';
    const lines: string[] = [];
    addLogSink((l) => lines.push(l));
    redactValue(secret);
    logger('t').warn(`odd answer for ${secret}`, { creds: [secret], note: `x${secret}y` });
    expect(lines.join('\n')).not.toContain(secret);
    expect(lines.join('\n')).toContain('odd answer for [redacted]');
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

  it('redacts the quoted value of a cookie option, as the report quotes a Windows path', () => {
    const lines = [
      `yt-dlp --cookies-from-browser 'firefox:C:\\Users\\Jo Q\\Profiles\\ab12.default' -- x`,
      `yt-dlp --cookies 'C:\\Users\\it'\\''s\\cookies.txt' -- x`,
      `yt-dlp --cookies="D:\\c k\\jar.txt" -- x`,
      `yt-dlp --cookies-from-browser 'chrome:unterminated profile`,
    ];
    const out = lines.map(redact).join('\n');
    for (const s of ['ab12', 'Jo Q', 'cookies.txt', 's\\', 'jar', 'unterminated'])
      expect(out).not.toContain(s);
    expect(out.match(/\[redacted\] -- x/g)).toHaveLength(3);
  });

  it('takes linear time on long hostile lines (security.md threat 17)', () => {
    // Each of these took seconds when a repeat before a fixed text was unbounded.
    const n = 64 * 1024;
    for (const unit of [
      'x-',
      '/',
      '\\',
      '__Secure-',
      'a',
      'a-',
      'http://',
      'a.',
      '?&',
      "--cookies '",
    ]) {
      const line = `[info] x: ${unit.repeat(Math.ceil(n / unit.length))}`;
      const start = performance.now();
      redact(line);
      expect(performance.now() - start, unit).toBeLessThan(300);
    }
  });
});

describe('recent problems (phase-5 §5.7)', () => {
  it('keeps the newest warnings and errors, redacted, and nothing quieter', () => {
    const log = logger('test');
    log.info('only info');
    for (let i = 0; i < RECENT_KEPT + 3; i++) log.warn(`warning ${String(i)}`);
    log.error('failed in', `${homedir()}/Music/secret.mp3`);
    const recent = recentProblems();
    expect(recent).toHaveLength(RECENT_KEPT);
    expect(recent.some((l) => l.includes('only info'))).toBe(false);
    expect(recent.at(-1)).toMatch(/ERROR \[test\] failed in ~\/Music\/secret\.mp3$/);
    expect(recent.join('\n')).not.toContain(homedir());
  });
});

// Audit ST1-2 (ADR-581): logging never throws into its caller.
describe('a log sink that fails', () => {
  it('loses the line in that sink only, and never throws', () => {
    const got: string[] = [];
    addLogSink(() => {
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    });
    addLogSink((line) => got.push(line));
    const log = logger('full-disk');
    expect(() => {
      log.error('download failed');
    }).not.toThrow();
    expect(got.at(-1)).toContain('download failed');
  });

  it('a part that throws while formatted is dropped, not thrown', () => {
    const hostile = new Error('x');
    Object.defineProperty(hostile, 'stack', {
      get() {
        throw new Error('getter');
      },
    });
    expect(() => {
      logger('hostile').warn(hostile);
    }).not.toThrow();
  });

  it('a closed stderr (EPIPE) is an error it handles, not an uncaught exception', () => {
    const epipe = Object.assign(new Error('write EPIPE'), { code: 'EPIPE' });
    // With no 'error' listener, emit throws: that is what becomes the uncaught exception.
    expect(() => process.stderr.emit('error', epipe)).not.toThrow();
    expect(() => {
      logger('pipe').info('after the reader left');
    }).not.toThrow();
  });
});
