import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { openDatabase } from './database';
import { playbackInfo, titleIsFileName, trackSummaries } from './summaries';

const A = 'a'.repeat(64); // the album's cover
const T = 'b'.repeat(64); // a track's own cover
const P = 'c'.repeat(64); // a cover still waiting for thumbnails

it('returns title, ordered artists, album and ready cover for known IDs and skips unknown ones', () => {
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
    INSERT INTO covers (hash, mime, bytes, state) VALUES
      ('${A}', 'image/png', 1, 'ready'), ('${T}', 'image/png', 1, 'ready'),
      ('${P}', 'image/png', 1, 'pending');
    INSERT INTO albums (id, title, title_norm, identity_key, cover_hash)
      VALUES (1, 'Night', 'night', 'k', '${A}');
    INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key, album_id,
        duration_ms, cover_hash)
      VALUES (5, 1, 'a.mp3', 1, 1, 'Song', 'song', 1, 1000, NULL),
        (6, 1, 'b.mp3', 1, 1, 'Bare', 'bare', NULL, NULL, '${P}'),
        (7, 1, 'c.mp3', 1, 1, 'Zero', 'zero', NULL, 0, NULL),
        (8, 1, 'd.mp3', 1, 1, 'Own', 'own', 1, 2000, '${T}');
    INSERT INTO track_artists (track_id, artist_id, role, position) VALUES
      (5, 2, 'featured', 1), (5, 1, 'primary', 0), (5, 3, 'remixer', 2);
  `);
  const artists = [
    { id: 1, name: 'Ana' },
    { id: 2, name: 'Bo' },
  ];
  const bare = { artist: '', artists: [], album: '', albumId: null, art: null, durationMs: null };
  expect(trackSummaries(sqlite, [5, 6, 7, 8, 99])).toEqual(
    expect.arrayContaining([
      // No cover of its own: the album's.
      {
        id: 5,
        title: 'Song',
        artist: 'Ana, Bo',
        artists,
        album: 'Night',
        albumId: 1,
        art: A,
        durationMs: 1000,
      },
      // A cover without thumbnails yet is no cover.
      { id: 6, title: 'Bare', ...bare },
      // A zero duration is unknown, as everywhere (player.load requires a positive one).
      { id: 7, title: 'Zero', ...bare },
      { id: 8, title: 'Own', ...bare, album: 'Night', albumId: 1, art: T, durationMs: 2000 },
    ]),
  );
  expect(trackSummaries(sqlite, [99])).toEqual([]);

  sqlite.exec(`UPDATE tracks SET codec = 'MPEG 1 Layer 3' WHERE id = 5;
    UPDATE tracks SET codec = 'FLAC' WHERE id = 6;`);
  expect(playbackInfo(sqlite, 5)).toEqual({
    durationMs: 1000,
    approximateSeek: true,
    meta: { title: 'Song', artist: 'Ana, Bo', album: 'Night', art: A },
    album: null,
    silence: null,
  });
  expect(playbackInfo(sqlite, 6)).toEqual({
    durationMs: null,
    approximateSeek: false,
    meta: { title: 'Bare', artist: '', album: '', art: null },
    album: null,
    silence: null,
  });
  // Album position and the analyzer's silence offsets (4.1's joins, ADR-224).
  sqlite.exec(`UPDATE tracks SET track_no = 3, silence_start_ms = 250, silence_end_ms = 900
    WHERE id = 5; UPDATE tracks SET track_no = 4, disc_no = 2 WHERE id = 8;`);
  expect(playbackInfo(sqlite, 5)).toMatchObject({
    album: { id: 1, disc: 1, track: 3 },
    silence: { startMs: 250, endMs: 900 },
  });
  expect(playbackInfo(sqlite, 8)).toMatchObject({ album: { id: 1, disc: 2, track: 4 } });
  expect(playbackInfo(sqlite, 7)).toMatchObject({ durationMs: null, approximateSeek: false });
  expect(playbackInfo(sqlite, 99)).toEqual({
    durationMs: null,
    approximateSeek: false,
    meta: null,
    album: null,
    silence: null,
  });

  // An untagged track's title is its file name (the scanner's fallback): never sent to Discord.
  sqlite.exec(`INSERT INTO tracks (id, root_id, rel_path, size, mtime_ms, title, sort_key)
    VALUES (9, 1, 'Mixes/01 secret.name.mp3', 1, 1, '01 secret.name', '01 secret.name');`);
  expect(titleIsFileName(sqlite, 9)).toBe(true);
  expect(titleIsFileName(sqlite, 5)).toBe(false);
  expect(titleIsFileName(sqlite, 99)).toBe(true);
  sqlite.close();
});
