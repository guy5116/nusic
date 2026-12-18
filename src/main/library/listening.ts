// Ratings, Loved, play and skip counts, and the listening history (phase-4 §4.5, ADR-260,
// ADR-263). The player decides what a play and a skip are (player/listens.ts); this writes them.
import type Database from 'better-sqlite3';
import { onMainCommand } from '../commands/dispatcher';
import type { Listen } from '../player/listens';
import { CREDITS } from './browse';

export interface ListeningDeps {
  sqlite: Database.Database;
  /** The playing (or loaded) track, for commands without track IDs. */
  current: () => number | null;
  /** Track rows changed: counts, rating or Loved (`library.changed` with `tracks`). */
  changed: () => void;
  /**
   * Runs inside the transaction that writes the listen, so what it writes (the scrobble queue,
   * ADR-302) lands with the listen or not at all.
   */
  recorded?: (l: Listen) => void;
  /** The output device's name as the Sound page shows it, for `plays.output_device` (ADR-467). */
  device?: () => string | null;
}

export interface Listening {
  /** Writes a listen to the history and, for a play or a skip, the track's counts. */
  record(l: Listen): void;
}

export function createListening(deps: ListeningDeps): Listening {
  const db = deps.sqlite;
  const insert = db.prepare(
    `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed, skipped,
       output_device, source)
     SELECT @trackId, json_object('title', t.title, 'artists', ${CREDITS},
         'album', (SELECT title FROM albums WHERE id = t.album_id)),
       @startedAt, @msListened, @completed, @skipped, @device, 'local'
     FROM tracks t WHERE t.id = @trackId`,
  );
  const count = db.prepare(
    `UPDATE tracks SET play_count = play_count + @completed, skip_count = skip_count + @skipped,
       last_played_at = CASE WHEN @completed THEN max(coalesce(last_played_at, 0), @startedAt)
         ELSE last_played_at END
     WHERE id = @trackId`,
  );
  const record = db.transaction((l: Listen) => {
    const row = {
      ...l,
      completed: l.completed ? 1 : 0,
      skipped: l.skipped ? 1 : 0,
      device: deps.device?.() ?? null,
    };
    if (insert.run(row).changes === 0) return;
    if (l.completed || l.skipped) count.run(row);
    deps.recorded?.(l);
  });
  const targets = (ids: number[] | undefined): number[] => {
    const cur = deps.current();
    return ids ?? (cur === null ? [] : [cur]);
  };
  const rate = db.prepare(
    // 0 is no rating: stored as NULL, like a track that never had one.
    'UPDATE tracks SET rating = nullif(?, 0) WHERE id IN (SELECT value FROM json_each(?))',
  );
  const love = db.prepare(
    'UPDATE tracks SET loved = ? WHERE id IN (SELECT value FROM json_each(?))',
  );
  const lovedNow = db.prepare('SELECT loved FROM tracks WHERE id = ?').pluck();

  onMainCommand('track.rate', ({ trackIds, rating }) => {
    const ids = targets(trackIds);
    if (rate.run(rating, JSON.stringify(ids)).changes > 0) deps.changed();
  });
  onMainCommand('track.love', ({ trackIds, loved }) => {
    const ids = targets(trackIds);
    const first = ids[0];
    if (first === undefined) return;
    // Without `loved`, a toggle: of the first track, applied to all.
    const on = loved ?? lovedNow.get(first) !== 1;
    if (love.run(on ? 1 : 0, JSON.stringify(ids)).changes > 0) deps.changed();
  });

  return {
    record(l) {
      record(l);
      if (l.completed || l.skipped) deps.changed();
    },
  };
}
