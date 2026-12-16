import { mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { rotatingFileSink } from './log-file';
import { addLogSink, logger } from './logger';

describe('rotatingFileSink', () => {
  it('rotates at the size limit and keeps a bounded number of files', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-log-'));
    const sink = rotatingFileSink(dir, 'main', 1000, 2);
    for (let i = 0; i < 100; i++) sink(`line ${String(i)} ${'x'.repeat(80)}`);
    expect(readdirSync(dir).sort()).toEqual(['main.1.log', 'main.2.log', 'main.log']);
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('line 99');
  });
});

describe('log scan', () => {
  it('leaves no token patterns in the log file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-logscan-'));
    addLogSink(rotatingFileSink(dir, 'scan'));
    const log = logger('scan-test');
    log.info('GET https://api.spotify.com/v1/me', {
      headers: { Authorization: 'Bearer BQD3xYz-0123456789abcdef' },
    });
    log.warn(
      'token refresh failed: {"access_token":"BQAabcdef0123456789","refresh_token":"AQCzzz9876543210"}',
    );
    log.error('remote pairing url http://192.168.1.5:7777/#t=4f1c2a9b8e7d6c5b4a39281706f5e4d3');
    log.info('Cookie: VISITOR_INFO1_LIVE=abcdefghijk; SID=xyz');
    const text = readFileSync(join(dir, 'scan.log'), 'utf8');
    for (const secret of [
      'BQD3xYz',
      'BQAabcdef',
      'AQCzzz',
      '4f1c2a9b8e7d',
      'VISITOR_INFO1_LIVE=abc',
      'SID=xyz',
    ]) {
      expect(text).not.toContain(secret);
    }
    expect(text).toMatch(/Bearer \[redacted\]/);
  });
});
