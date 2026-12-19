// The trust boundary for databases from elsewhere (ADR-570): what Nusic writes passes, and a row
// it wouldn't write, in any column that becomes a path, a file name, a URL or what the UI draws,
// refuses the file.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import { JobStore } from '../downloads/jobs';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { UndoLog } from '../library/undo';
import { openDatabase } from './database';
import { foreignProblem } from './foreign';

const HASH = 'a'.repeat(64);

/** A library as Nusic's own code writes it: songs, a cover, a playlist, a job, a trashed song. */
function library(): Database.Database {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-foreign-'));
  const opened = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, 'migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
  const repo = new LibraryRepo(db);
  repo.applyBatch(1, planRecords(planLibrary(60)), 1);
  db.prepare("INSERT INTO covers (hash, mime, bytes) VALUES (?, 'image/png', 10)").run(HASH);
  db.prepare('UPDATE tracks SET cover_hash = ?, rating = 5 WHERE id = 1').run(HASH);
  new PlaylistRepo(db).create('Road trip');
  new JobStore(db).add([{ url: 'https://archive.org/details/x', source: 'archive' }]);
  const undo = new UndoLog(db, () => 1_700_000_000_000);
  undo.push({ kind: 'trash', payload: repo.removeTracks([2], { at: 1_700_000_000_000 }) });
  db.prepare(
    `INSERT INTO import_sessions (id, source_kind, source_ref, name, status, created_at)
     VALUES ('s1', 'file', 'list.csv', 'List', 'matching', 1)`,
  ).run();
  return db;
}

describe('a database from elsewhere', () => {
  it('passes when every row is one Nusic writes', () => {
    expect(foreignProblem(library())).toBeNull();
  });

  it.each([
    ['a job ID that climbs out of staging', "UPDATE download_jobs SET id = '../../Music'"],
    ['a job URL that is not http(s)', "UPDATE download_jobs SET url = 'file:///etc/passwd'"],
    ['a cover hash that is a path', "UPDATE covers SET hash = '../../.ssh/id_ed25519'"],
    ['a song’s cover hash that is a path', "UPDATE tracks SET cover_hash = '../x' WHERE id = 1"],
    ['an album’s cover hash that is a path', "UPDATE albums SET cover_hash = '/etc/passwd'"],
    ['a song path that climbs out', "UPDATE tracks SET rel_path = '../../x.mp3' WHERE id = 1"],
    // Elsewhere a backslash is part of a file's name.
    ...(process.platform === 'win32'
      ? [
          [
            'a song path that climbs out',
            "UPDATE tracks SET rel_path = 'a\\..\\..\\x' WHERE id = 1",
          ],
        ]
      : []),
    ['an absolute song path', "UPDATE tracks SET rel_path = '/etc/passwd' WHERE id = 1"],
    ['a removed file that climbs out', "INSERT INTO removed_files VALUES (1, '../x', 1, 1, 1)"],
    ['a folder that is not a path', "UPDATE library_roots SET path = 'Music'"],
    // The UI draws these: a rating of 6 broke the Songs table (ST2-2).
    ['a rating over 5', 'UPDATE tracks SET rating = 6 WHERE id = 1'],
    ['a negative rating', 'UPDATE tracks SET rating = -1 WHERE id = 1'],
    ['a negative play count', 'UPDATE tracks SET play_count = -3 WHERE id = 1'],
    ['a time no date can hold', 'UPDATE tracks SET added_at = 1e20 WHERE id = 1'],
    ['a time as text', "UPDATE tracks SET last_played_at = 'yesterday' WHERE id = 1"],
    ['a flag that is not one', 'UPDATE tracks SET loved = 2 WHERE id = 1'],
    ['an unknown playlist kind', "UPDATE playlists SET kind = 'evil'"],
    ['an unknown cover state', "UPDATE covers SET state = 'evil'"],
    ['an unknown job status', "UPDATE download_jobs SET status = 'evil'"],
    ['an unknown import status', "UPDATE import_sessions SET status = 'evil'"],
    [
      'a trashed song’s rating, which Undo would put back',
      `UPDATE undo_log SET payload_json = json_set(payload_json, '$.tracks[0].rating', 6)`,
    ],
    [
      'a trigger, which would run on Nusic’s own writes',
      'CREATE TRIGGER t AFTER UPDATE ON meta BEGIN UPDATE tracks SET rating = 6; END',
    ],
    [
      'a view in a table’s place, whose rows the checks would not see',
      "DROP TABLE covers; CREATE VIEW covers AS SELECT '../x' AS hash",
    ],
    ['genres that are not a list', "UPDATE tracks SET genres_json = '{}' WHERE id = 1"],
    ['JSON that is not JSON', "UPDATE download_jobs SET options_json = '{'"],
    [
      'a trashed song’s path, which Undo would put back',
      `UPDATE undo_log SET payload_json = json_set(payload_json, '$.tracks[0].rel_path', '../x')`,
    ],
    [
      'a trashed song’s cover, which Undo would put back',
      `UPDATE undo_log SET payload_json = json_set(payload_json, '$.tracks[0].cover_hash', '../x')`,
    ],
  ])('is refused for %s', (_name, sql) => {
    const db = library();
    db.pragma('foreign_keys = OFF');
    db.exec(sql);
    expect(foreignProblem(db)).not.toBeNull();
  });

  it('takes a portable library with its own folder only', () => {
    const db = library();
    db.exec("UPDATE library_roots SET mode = 'portable'");
    expect(foreignProblem(db, { portable: true })).toBeNull();
    // A second folder: downloads would file into it, though the user never chose it.
    db.exec("INSERT INTO library_roots (path, mode) VALUES ('/home/someone/.config', 'managed')");
    expect(foreignProblem(db)).toBeNull();
    expect(foreignProblem(db, { portable: true })).toBe('library_roots');
  });

  it('skips columns an older schema doesn’t have yet', () => {
    const db = library();
    db.exec('ALTER TABLE tracks DROP COLUMN hf_db; DROP TABLE history_imports');
    expect(foreignProblem(db)).toBeNull();
  });
});
