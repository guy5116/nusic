import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { DownloadJobSchema, LOG_KEPT } from '../../shared/downloads';
import { openDatabase } from '../db/database';
import { forUi, HISTORY_KEPT, JobStore, NO_CHOICES, ulid } from './jobs';

function open(): { jobs: JobStore; file: string; sqlite: Database.Database } {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-jobs-'));
  const file = join(dir, 'library.sqlite');
  const r = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  return { jobs: new JobStore(r.value.sqlite), file, sqlite: r.value.sqlite };
}

const urls = (n: number) =>
  Array.from({ length: n }, (_, i) => ({
    url: `https://youtu.be/${String(i)}`,
    source: 'youtube',
  }));
const order = (jobs: JobStore) => jobs.queued().map((q) => jobs.get(q.id)?.url.slice(-1));

describe('the job store', () => {
  it("keeps each job's import choices; older rows and bad fields fall back", () => {
    const { jobs, sqlite } = open();
    const choices = {
      rootId: 3,
      template: '{artist} - {title}.{ext}',
      splitChapters: true,
      musicbrainz: true,
      sponsorblock: false,
      playlistId: 7,
      group: 'https://archive.org/details/x',
    };
    const [job] = jobs.add([{ url: 'https://youtu.be/c', source: 'youtube', choices }]);
    expect(jobs.get(job?.id ?? '')?.choices).toEqual(choices);
    const [old, bad] = jobs.add(urls(2));
    // A row from before 2.5, and one whose choices don't parse.
    sqlite
      .prepare('UPDATE download_jobs SET options_json = ? WHERE id = ?')
      .run('{"format":"original"}', old?.id);
    sqlite
      .prepare('UPDATE download_jobs SET options_json = ? WHERE id = ?')
      .run('{"rootId":-1,"musicbrainz":"yes","template":7}', bad?.id);
    expect(jobs.get(old?.id ?? '')).toMatchObject({ format: 'original', choices: NO_CHOICES });
    expect(jobs.get(bad?.id ?? '')?.choices).toEqual(NO_CHOICES);
  });

  it('makes ULIDs that sort by time', () => {
    const a = ulid(1_000);
    const b = ulid(2_000);
    expect(a).toMatch(/^[0-9A-HJKMNP-TV-Z]{26}$/);
    expect(a < b).toBe(true);
    expect(ulid(1_000)).not.toBe(a);
  });

  it('queues jobs in order, persisted, and shows the UI only what it needs', () => {
    const { jobs, file } = open();
    const added = jobs.add(urls(3));
    expect(added.map((j) => j.status)).toEqual(['queued', 'queued', 'queued']);
    expect(order(jobs)).toEqual(['0', '1', '2']);

    jobs.set(added[0]?.id ?? '', {
      status: 'failed',
      stage: 'downloading',
      error: { code: 'HTTP_403', messageKey: 'error.download.http403', detail: 'x' },
      title: 'T',
      trackId: 7,
      confirmed: true,
    });
    // A second connection sees exactly what was written.
    const reopened = openDatabase({
      file,
      migrationsDir: join(import.meta.dirname, '../db/migrations'),
      backupsDir: join(file, '..', 'backups'),
      appVersion: '0.0.1',
    });
    if (!reopened.ok) throw new Error(reopened.error.code);
    const again = new JobStore(reopened.value.sqlite);
    const read = again.get(added[0]?.id ?? '');
    expect(read).toMatchObject({
      status: 'failed',
      stage: 'downloading',
      error: { code: 'HTTP_403', messageKey: 'error.download.http403', detail: 'x' },
      title: 'T',
      trackId: 7,
      confirmed: true,
    });
    const ui = forUi(read ?? (added[0] as never));
    expect(Object.keys(ui)).not.toContain('confirmed');
    expect(DownloadJobSchema.strict().safeParse(ui).success).toBe(true);
  });

  it('requeues in place after an interruption, or at the end for a retry', () => {
    const { jobs } = open();
    const [a, b] = jobs.add(urls(3));
    jobs.set(a?.id ?? '', { status: 'downloading', progress: 0.5 });
    expect(order(jobs)).toEqual(['1', '2']);
    expect(jobs.requeue(a?.id ?? '', { keep: true })).toMatchObject({ progress: null });
    expect(order(jobs)).toEqual(['0', '1', '2']);
    jobs.set(b?.id ?? '', { status: 'failed' });
    jobs.requeue(b?.id ?? '', { keep: false });
    expect(order(jobs)).toEqual(['0', '2', '1']);
  });

  it('moves a queued job before another, or to the end, and renumbers when it must', () => {
    const { jobs } = open();
    const [a, , , d] = jobs.add(urls(4));
    jobs.move(d?.id ?? '', a?.id ?? '');
    expect(order(jobs)).toEqual(['3', '0', '1', '2']);
    jobs.move(d?.id ?? '', null);
    expect(order(jobs)).toEqual(['0', '1', '2', '3']);
    // Moving the last job to second place again and again halves one gap each time; it ends
    // in a renumbering, never in a tie.
    const expected = ['0', '1', '2', '3'];
    for (let i = 0; i < 60; i++) {
      const q = jobs.queued();
      jobs.move(q.at(-1)?.id ?? '', q[1]?.id ?? '');
      expected.splice(1, 0, expected.pop() ?? '');
    }
    expect(order(jobs)).toEqual(expected);
    expect(new Set(jobs.queued().map((q) => q.position)).size).toBe(4);
    // Only queued jobs move.
    jobs.set(a?.id ?? '', { status: 'downloading' });
    expect(jobs.move(a?.id ?? '', null)).toBeUndefined();
  });

  it('retries every failed job in one go, at the end of the queue', () => {
    const { jobs } = open();
    const [a, b, c] = jobs.add(urls(3));
    for (const j of [a, c])
      jobs.set(j?.id ?? '', {
        status: 'failed',
        attempts: 3,
        error: { code: 'TIMEOUT', messageKey: 'error.download.timeout' },
      });
    jobs.set(b?.id ?? '', { status: 'done' });
    expect(jobs.retryFailed().map((j) => j.url)).toEqual([a?.url, c?.url]);
    expect(jobs.queued()).toHaveLength(2);
    expect(jobs.get(a?.id ?? '')).toMatchObject({ attempts: 0, error: null, status: 'queued' });
  });

  it('leaves out of "Retry all failed" what retrying cannot help (ADR-145)', () => {
    const { jobs } = open();
    const [a, b, c] = jobs.add(urls(3));
    jobs.set(a?.id ?? '', {
      status: 'failed',
      error: { code: 'GEO_BLOCKED', messageKey: 'error.download.geoBlocked' },
    });
    jobs.set(b?.id ?? '', {
      status: 'failed',
      error: { code: 'HTTP_403', messageKey: 'error.download.http403' },
    });
    jobs.set(c?.id ?? '', {
      status: 'failed',
      error: { code: 'TOO_LARGE', messageKey: 'error.download.tooLarge' },
    });
    expect(jobs.retryFailed().map((j) => j.url)).toEqual([b?.url]);
    expect(jobs.get(a?.id ?? '')?.status).toBe('failed');
    expect(jobs.get(c?.id ?? '')?.status).toBe('failed');
  });

  it('at launch requeues work caught mid-flight, fails work caught filing, and trims history', () => {
    const { jobs } = open();
    const added = jobs.add(urls(5));
    const statuses = ['resolving', 'downloading', 'tagging', 'filing', 'indexing'] as const;
    added.forEach((j, i) => jobs.set(j.id, { status: statuses[i] ?? 'queued', progress: 0.3 }));
    expect(jobs.recover()).toBe(5);
    expect(added.map((j) => jobs.get(j.id)?.status)).toEqual([
      'queued',
      'queued',
      'queued',
      'failed',
      'failed',
    ]);
    expect(jobs.get(added[3]?.id ?? '')?.error?.code).toBe('INTERRUPTED');
    expect(jobs.get(added[0]?.id ?? '')?.progress).toBeNull();

    const extra = jobs.add(urls(HISTORY_KEPT + 5));
    for (const j of extra) jobs.set(j.id, { status: 'done' });
    jobs.recover();
    expect(jobs.all().filter((j) => j.status !== 'queued')).toHaveLength(HISTORY_KEPT);
    expect(jobs.queued()).toHaveLength(3); // the queue itself is never trimmed
  });

  it('reads a status from a newer app as failed, and keeps the last log lines', () => {
    const { jobs } = open();
    const [a] = jobs.add(urls(1));
    jobs.set(a?.id ?? '', { status: 'teleporting' as never });
    expect(jobs.get(a?.id ?? '')?.status).toBe('failed');
    jobs.setLog(a?.id ?? '', {
      lines: Array.from({ length: LOG_KEPT + 50 }, (_, i) => `line ${String(i)}`),
      commands: [['yt-dlp', '-J', '--', 'https://archive.org/details/x']],
    });
    const log = jobs.log(a?.id ?? '');
    expect(log.lines).toHaveLength(LOG_KEPT);
    expect(log.lines.at(-1)).toBe(`line ${String(LOG_KEPT + 49)}`);
    expect(log.commands).toEqual([['yt-dlp', '-J', '--', 'https://archive.org/details/x']]);
    expect(jobs.log('nope')).toEqual({ lines: [], commands: [] });
  });

  it('reads a log written before 2.7, which held its lines alone', () => {
    const { jobs, sqlite } = open();
    const [a] = jobs.add(urls(1));
    sqlite
      .prepare('UPDATE download_jobs SET log_tail = ? WHERE id = ?')
      .run(JSON.stringify(['ERROR: old']), a?.id ?? '');
    expect(jobs.log(a?.id ?? '')).toEqual({ lines: ['ERROR: old'], commands: [] });
  });
});
