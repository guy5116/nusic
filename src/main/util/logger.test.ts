import { homedir } from 'node:os';
import { describe, expect, it } from 'vitest';
import { redact } from './logger';

describe('redact', () => {
  it.each([
    ['Authorization: Bearer abc.def.ghi123', 'abc.def.ghi123'],
    ['{"access_token":"tok_12345678"}', 'tok_12345678'],
    ['refresh_token=r-secret-value&x=1', 'r-secret-value'],
    ['Cookie: SID=abcdef; HSID=xyz', 'SID=abcdef'],
    ['http://192.168.1.4:8080/#t=0123456789abcdef', '0123456789abcdef'],
    ['client_secret: s3cr3t', 's3cr3t'],
  ])('strips secrets from %s', (input, secret) => {
    expect(redact(input)).not.toContain(secret);
  });

  it('replaces the home directory', () => {
    expect(redact(`${homedir()}/Music/a.mp3`)).toBe('~/Music/a.mp3');
  });
});
