import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { NET_LOG_KEEP, netLogWriter } from './net-log';

describe('net_log', () => {
  it('keeps only the newest 5,000 rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-netlog-'));
    const opened = openDatabase({
      file: join(dir, 'library.sqlite'),
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(dir, 'backups'),
      appVersion: '0.0.1',
    });
    if (!opened.ok) throw new Error(opened.error.code);
    const { sqlite } = opened.value;
    const write = netLogWriter(sqlite);
    const total = NET_LOG_KEEP + 25;
    sqlite.transaction(() => {
      for (let i = 0; i < total; i++)
        write({
          at: i,
          host: 'musicbrainz.org',
          purpose: 'musicbrainz',
          bytesOut: 0,
          bytesIn: i,
          status: i % 2 ? 200 : null,
        });
    })();
    const stats = sqlite
      .prepare('SELECT COUNT(*) AS n, MIN(at) AS oldest, MAX(at) AS newest FROM net_log')
      .get() as { n: number; oldest: number; newest: number };
    expect(stats).toEqual({ n: NET_LOG_KEEP, oldest: 25, newest: total - 1 });
    const cols = (sqlite.prepare('PRAGMA table_info(net_log)').all() as { name: string }[]).map(
      (c) => c.name,
    );
    expect(cols).toEqual(['id', 'at', 'host', 'purpose', 'bytes_out', 'bytes_in', 'status']);
    sqlite.close();
  });
});
