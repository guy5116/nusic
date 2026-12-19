// The database reader (ADR-465): every read the worker answers works on a read-only connection,
// opened as the worker opens it, and gives what main's own connection would.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import { planLibrary, planRecords } from '../../../scripts/lib/library-plan';
import type { SmartRules } from '../../shared/smart';
import { createChecks } from '../doctor/checks';
import { PlaylistRepo } from '../library/playlists';
import { LibraryRepo } from '../library/repo';
import { smartQuery } from '../library/smart';
import { createStats } from '../library/stats';
import { openDatabase } from './database';
import { createReads, readsFor } from './reader';

const NOW = Date.UTC(2026, 11, 18, 12);
const DAY = 86_400_000;

it('answers stats, smart playlists and the Doctor on a read-only connection, as main reads them', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-reader-'));
  const file = join(dir, 'library.sqlite');
  const opened = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, 'migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  db.prepare("INSERT INTO library_roots (path, mode) VALUES (?, 'watched')").run(dir);
  new LibraryRepo(db).applyBatch(1, planRecords(planLibrary(60)).slice(0, 60), 1);
  const ids = db.prepare('SELECT id FROM tracks ORDER BY id').pluck().all() as number[];
  const play = db.prepare(
    `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed, skipped,
       source) VALUES (?, '{"title":"x","artists":"y","album":"z"}', ?, 60000, 1, 0, 'local')`,
  );
  ids.forEach((id, i) => play.run(id, NOW - (i % 9) * DAY));
  // A text rule: it needs the folding function on whichever connection runs it.
  const rules: SmartRules = {
    match: 'any',
    rules: [
      { field: 'title', op: 'contains', value: 'e' },
      { field: 'artist', op: 'startsWith', value: 'a' },
    ],
    sort: { by: 'title', desc: false },
    limit: null,
  };
  const main = new PlaylistRepo(db, () => NOW);
  const smart = main.createSmart('Words', rules);
  const manual = main.create('Mine', ids.slice(0, 3));

  const ro = new Database(file, { readonly: true, fileMustExist: true });
  ro.pragma('trusted_schema = OFF');
  const reads = createReads(ro);
  expect(reads.stats('all', NOW)).toEqual(createStats(db).get('all', NOW));
  expect(reads.stats('week', NOW).plays).toBeGreaterThan(0);
  const matched = smartQuery(db, rules, NOW);
  expect(matched.length).toBeGreaterThan(0);
  expect(reads.smart(rules, NOW)).toEqual(matched);
  expect(reads.smartTracks(smart, NOW)).toEqual(matched);
  expect(reads.smartTracks(manual, NOW)).toBeNull();
  expect(reads.playlists(NOW)).toEqual(main.list());
  expect(reads.playlist(smart, NOW)).toEqual(main.get(smart));
  expect(reads.playlist(manual, NOW)).toEqual(main.get(manual));
  expect(reads.exportRows(smart, NOW)).toEqual(main.exportRows(smart));
  expect(reads.summary()).toEqual(createChecks(db).summary());
});

// ST1-4: a network-share library holds an exclusive lock for the session (ADR-343), so a second
// connection never reads; the reads main wires up use main's connection there (ADR-574).
it('answers reads on a library opened with exclusive locking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-reader-'));
  const file = join(dir, 'library.sqlite');
  const opened = openDatabase({
    file,
    migrationsDir: join(import.meta.dirname, 'migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
    exclusive: true,
  });
  if (!opened.ok) throw new Error(opened.error.code);
  const db = opened.value.sqlite;
  new PlaylistRepo(db).create('Road trip');
  // What the worker's own connection meets: the file is locked.
  const second = new Database(file, { readonly: true, fileMustExist: true, timeout: 50 });
  expect(() => second.prepare('SELECT count(*) FROM playlists').get()).toThrow(/locked/);
  second.close();
  const reads = readsFor(db, { dbFile: file, workerFile: join(dir, 'none.js'), exclusive: true });
  const t0 = Date.now();
  expect((await reads.playlists(NOW)).map((p) => p.name)).toContain('Road trip');
  expect(Date.now() - t0).toBeLessThan(1000);
  reads.stop();
  db.close();
});
