import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
} from 'node:fs';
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

  // Audit ST1-2 (ADR-581): a failed rotation closed the file and never reopened it, so every
  // later line threw EBADF, out of whatever code was logging.
  it('keeps appending when a rotation fails, and rotates again once it can', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-log-'));
    // main.1.log is a folder with something in it: the rotation can't clear the way.
    mkdirSync(join(dir, 'main.1.log', 'held'), { recursive: true });
    const sink = rotatingFileSink(dir, 'main', 100, 1);
    const line = (i: number): string => `line ${String(i)} ${'x'.repeat(40)}`;
    for (let i = 0; i < 5; i++)
      expect(() => {
        sink(line(i));
      }).not.toThrow();
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('line 4');
    rmSync(join(dir, 'main.1.log'), { recursive: true });
    for (let i = 5; i < 10; i++) sink(line(i));
    expect(statSync(join(dir, 'main.1.log')).isFile()).toBe(true);
    expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('line 9');
  });

  // The audit's own probe, inverted: the folder turns read-only at rotation, then recovers.
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'logs through a rotation the folder refuses, and after the folder recovers',
    () => {
      const dir = mkdtempSync(join(tmpdir(), 'nusic-log-'));
      addLogSink(rotatingFileSink(dir, 'main', 200, 3));
      const log = logger('st1');
      log.info('x'.repeat(150));
      chmodSync(dir, 0o500);
      const outcomes: string[] = [];
      const attempt = (text: string): void => {
        try {
          log.warn(text);
          outcomes.push('ok');
        } catch (e) {
          outcomes.push(String((e as NodeJS.ErrnoException).code));
        }
      };
      try {
        for (let i = 0; i < 3; i++) attempt('y'.repeat(100));
      } finally {
        chmodSync(dir, 0o700);
      }
      attempt('after the folder recovered');
      expect(outcomes).toEqual(['ok', 'ok', 'ok', 'ok']);
      expect(readFileSync(join(dir, 'main.log'), 'utf8')).toContain('after the folder recovered');
    },
  );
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
    expect(text).toContain('[redacted]');
  });
});
