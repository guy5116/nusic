import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from './database';
import { playbackInfo, trackSummaries } from './summaries';

it('returns title, ordered artists and album for known IDs and skips unknown ones', () => {
  const dir = mkdtempSync(join(tmpdir(), 'nusic-sum-'));
  const r = openDatabase({
    file: join(dir, 'library.sqlite'),
    migrationsDir: join(import.meta.dirname, 'migrations'),
    backupsDir: join(dir, 'backups'),
    appVersion: '0.0.1',
  });
  if (!r.ok) throw new Error(r.error.code);
  const { sqlite } = r.value;
  sqlite.exec(`
    INSERT INTO library_roots (id, path, mode) VALUES (1, '/music', 'watched');
    INSERT INTO artists (id, name, name_norm, sort_key) VALUES
      (1, 'Ana', 'ana', 'ana'), (2, 'Bo', 'bo', 'bo'), (3, 'Remixer', 'remixer', 'remixer');
    INSERT INTO albums (id, title, title_norm, identity_key) VALUES (1, 'Night', 'night', 'k');
    INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, album_id, duration_ms)
      VALUES (5, 1, 'a.mp3', 1, 1, 'Song', 'song', 1, 1000), (6, 1, 'b.mp3', 1, 1, 'Bare', 'bare', NULL, NULL),
        (7, 1, 'c.mp3', 1, 1, 'Zero', 'zero', NULL, 0);
    INSERT INTO track_artists (track_id, artist_id, role, position) VALUES
      (5, 2, 'featured', 1), (5, 1, 'primary', 0), (5, 3, 'remixer', 2);
  `);
  expect(trackSummaries(sqlite, [5, 6, 7, 99])).toEqual(
    expect.arrayContaining([
      { id: 5, title: 'Song', artist: 'Ana, Bo', album: 'Night', durationMs: 1000 },
      { id: 6, title: 'Bare', artist: '', album: '', durationMs: null },
      // A zero duration is unknown, as everywhere (player.load requires a positive one).
      { id: 7, title: 'Zero', artist: '', album: '', durationMs: null },
    ]),
  );
  expect(trackSummaries(sqlite, [99])).toEqual([]);

  sqlite.exec(`UPDATE tracks SET codec = 'MPEG 1 Layer 3' WHERE id = 5;
    UPDATE tracks SET codec = 'FLAC' WHERE id = 6;`);
  expect(playbackInfo(sqlite, 5)).toEqual({ durationMs: 1000, approximateSeek: true });
  expect(playbackInfo(sqlite, 6)).toEqual({ durationMs: null, approximateSeek: false });
  expect(playbackInfo(sqlite, 7)).toEqual({ durationMs: null, approximateSeek: false });
  expect(playbackInfo(sqlite, 99)).toEqual({ durationMs: null, approximateSeek: false });
  sqlite.close();
});
