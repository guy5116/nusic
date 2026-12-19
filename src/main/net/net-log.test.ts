import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../db/database';
import { NETWORK_SERVICES, serviceText } from '../../shared/integrations';
import { PRIVACY_CHOICES } from '../../shared/onboarding';
import { settingById } from '../../shared/settings';
import { SPONSORBLOCK_HOST } from '../downloads/ytdlp';
import { lastContact, NET_LOG_KEEP, netActivity, netLogWriter } from './net-log';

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

  it('sums each host and purpose for the privacy view, newest first (phase-5 §5.7)', () => {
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
    const row = { bytesOut: 10, bytesIn: 100, status: 200 };
    write({ ...row, at: 1, host: 'musicbrainz.org', purpose: 'musicbrainz' });
    write({ ...row, at: 2, host: 'discord-ipc', purpose: 'discord', status: null });
    write({ ...row, at: 3, host: 'musicbrainz.org', purpose: 'musicbrainz' });
    const got = netActivity(sqlite, 2);
    expect(got.activity.map((r) => r.at)).toEqual([3, 2]);
    expect(got.services).toEqual([
      {
        host: 'musicbrainz.org',
        purpose: 'musicbrainz',
        last: 3,
        count: 2,
        bytesOut: 20,
        bytesIn: 200,
      },
      { host: 'discord-ipc', purpose: 'discord', last: 2, count: 1, bytesOut: 10, bytesIn: 100 },
    ]);
    sqlite.close();
  });

  it('finds when a service last made a request, by purpose and host (ADR-544)', () => {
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
    const row = { bytesOut: 0, bytesIn: 0, status: null };
    write({ ...row, at: 5, host: 'coverartarchive.org', purpose: 'cover-art' });
    write({ ...row, at: 4, host: 'musicbrainz.org', purpose: 'musicbrainz' });
    write({ ...row, at: 7, host: SPONSORBLOCK_HOST, purpose: 'yt-dlp' });
    write({ ...row, at: 9, host: 'www.youtube.com', purpose: 'yt-dlp-search' });
    // A pasted link isn't a search; a tool's update check isn't Nusic's.
    write({ ...row, at: 10, host: 'www.youtube.com', purpose: 'yt-dlp' });
    write({ ...row, at: 11, host: 'api.github.com', purpose: 'update-check' });
    write({ ...row, at: 3, host: 'github.com', purpose: 'update-download' });
    const last = (id: string): number | null => {
      const s = NETWORK_SERVICES.find((x) => x.id === id);
      return s ? lastContact(sqlite, s.purposes, 'host' in s ? s.host : undefined) : -1;
    };
    expect(last('musicbrainz')).toBe(5);
    expect(last('sponsorblock')).toBe(7);
    expect(last('search')).toBe(9);
    expect(last('lrclib')).toBeNull();
    expect(last('updates')).toBe(3);
    sqlite.close();
  });
});

describe('the privacy dashboard’s network services (ADR-544)', () => {
  it('show each onboarding switch in onboarding’s words, and Spotify, AcoustID and the remote', () => {
    expect(NETWORK_SERVICES.map((s) => s.id)).toEqual([
      'musicbrainz',
      'lrclib',
      'sponsorblock',
      'search',
      'listenbrainz',
      'lastfm',
      'spotify',
      'deezer',
      'acoustid',
      'updates',
      'remote',
    ]);
    for (const id of PRIVACY_CHOICES) {
      const s = NETWORK_SERVICES.find((x) => 'setting' in x && x.setting === id);
      const def = settingById.get(id);
      expect(s && serviceText(s)).toEqual({
        nameKey: def?.labelKey,
        sendsKey: def?.descriptionKey,
        view: `settings/${id.replaceAll('.', '/')}`,
      });
    }
  });
});
