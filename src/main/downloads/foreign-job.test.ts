// A queued job from a database Nusic didn't write (a restored backup or a portable library):
// its ID names its staging folder, which a run empties first, and its URL is fetched (S3-1).
// The trust boundary refuses such a database (db/foreign.ts); this is the run's own check.
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { setupDownloads, waitFor } from '../../../tests/fixtures/downloads';
import { openDatabase } from '../db/database';

function seed(dir: string, id: string, url: string): void {
  const opened = openDatabase({
    file: join(dir, 'userData', 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, '../db/migrations'),
    backupsDir: join(dir, 'userData', 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  opened.value.sqlite
    .prepare(
      `INSERT INTO download_jobs (id, url, source_kind, status, created_at, updated_at, position)
       VALUES (?, ?, 'archive', 'queued', 1, 1, 1)`,
    )
    .run(id, url);
  opened.value.sqlite.close();
}

it('never empties a folder outside staging that a job ID names; the job fails', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-foreign-job-'));
  // The user's own folder beside userData, as ~/Music is beside ~/.config/Nusic.
  const victim = join(dir, 'Precious');
  mkdirSync(victim, { recursive: true });
  writeFileSync(join(victim, 'thesis.docx'), 'years of work');
  seed(dir, '../../Precious', 'https://archive.org/details/x');
  const s = setupDownloads({ dir });
  await waitFor(() => {
    expect(s.statusOf('../../Precious')).toBe('failed');
  });
  expect(s.jobs().find((j) => j.id === '../../Precious')?.error?.code).toBe('SECURITY_PATH');
  expect(existsSync(join(victim, 'thesis.docx'))).toBe(true);
  s.service.stop();
});

it('screens a queued job’s URL again before yt-dlp fetches it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-foreign-job-'));
  const id = '01JFAKEJ0B0000000000000000';
  seed(dir, id, 'http://192.168.1.1/admin');
  const s = setupDownloads({ dir });
  await waitFor(() => {
    expect(s.statusOf(id)).toBe('failed');
  });
  expect(s.jobs().find((j) => j.id === id)?.error?.code).toBe('IMPORT_URL_LOCAL');
  expect(s.rows).toEqual([]); // no yt-dlp run was recorded
  s.service.stop();
});
