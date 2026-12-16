import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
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
  });
});
