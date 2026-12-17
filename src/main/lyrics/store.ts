// Lyrics in the library database (data-model.md, ADR-280): one `track_lyrics` row per source of
// a track, the words of all of them in `lyrics_fts` (rowid = track id), and the track's
// has_lyrics flags. Callers run these inside their own transaction when they write more.
import type Database from 'better-sqlite3';
import { z } from 'zod';
import {
  LYRICS_SOURCES,
  LyricLineSchema,
  LyricsSchema,
  LyricsSourceSchema,
  lyricsText,
  type Lyrics,
  type LyricsSource,
} from '../../shared/lyrics';

export interface StoredLyrics {
  source: LyricsSource;
  /** null: LRCLIB was asked and had none. */
  lyrics: Lyrics | null;
  at: number;
}

const RowSchema = z.object({
  source: LyricsSourceSchema,
  synced: z.union([z.literal(0), z.literal(1)]),
  linesJson: z.string(),
  at: z.number().int(),
});
const LinesSchema = z.array(LyricLineSchema);

export class LyricsStore {
  private readonly s;

  constructor(private readonly db: Database.Database) {
    const p = (sql: string): Database.Statement => db.prepare(sql);
    this.s = {
      put: p(`INSERT INTO track_lyrics (track_id, source, synced, lines_json, at)
        VALUES (?, ?, ?, ?, ?) ON CONFLICT(track_id, source) DO UPDATE SET
        synced = excluded.synced, lines_json = excluded.lines_json, at = excluded.at`),
      drop: p('DELETE FROM track_lyrics WHERE track_id = ? AND source = ?'),
      rows: p(`SELECT source, synced, lines_json AS linesJson, at FROM track_lyrics
        WHERE track_id = ?`),
      ftsDelete: p('DELETE FROM lyrics_fts WHERE rowid = ?'),
      ftsInsert: p('INSERT INTO lyrics_fts (rowid, track_id, text) VALUES (?, ?, ?)'),
      flags: p('UPDATE tracks SET has_lyrics = ?, has_synced_lyrics = ? WHERE id = ?'),
    };
  }

  /** Every source's lyrics for a track, in LYRICS_SOURCES order. A bad row is left out. */
  get(trackId: number): StoredLyrics[] {
    const order = (x: StoredLyrics): number => LYRICS_SOURCES.indexOf(x.source);
    return this.rows(trackId).toSorted((a, b) => order(a) - order(b));
  }

  private rows(trackId: number): StoredLyrics[] {
    return this.s.rows.all(trackId).flatMap((raw): StoredLyrics[] => {
      const row = RowSchema.safeParse(raw);
      if (!row.success) return [];
      const { source, synced, linesJson, at } = row.data;
      let lines: unknown;
      try {
        lines = JSON.parse(linesJson);
      } catch {
        return [];
      }
      const empty = LinesSchema.safeParse(lines).data?.length === 0;
      const lyrics = LyricsSchema.safeParse({ synced: synced === 1, lines });
      if (empty) return [{ source, lyrics: null, at }];
      return lyrics.success ? [{ source, lyrics: lyrics.data, at }] : [];
    });
  }

  /**
   * Sets sources' lyrics for a track (null stores "none", which only LRCLIB's misses use; `drop`
   * removes the row); then the flags and the index follow.
   */
  set(
    trackId: number,
    changes: Partial<Record<LyricsSource, Lyrics | null | 'drop'>>,
    at: number,
  ): void {
    this.db.transaction(() => {
      for (const [source, lyrics] of Object.entries(changes)) {
        if (lyrics === 'drop') this.s.drop.run(trackId, source);
        else
          this.s.put.run(
            trackId,
            source,
            lyrics?.synced ? 1 : 0,
            JSON.stringify(lyrics?.lines ?? []),
            at,
          );
      }
      this.reindex(trackId);
    })();
  }

  /** Rebuilds a track's search entry and flags from its stored lyrics. */
  reindex(trackId: number): void {
    const all = this.get(trackId).flatMap((x) => (x.lyrics ? [x.lyrics] : []));
    const texts = [...new Set(all.map(lyricsText))];
    this.s.ftsDelete.run(trackId);
    if (texts.length > 0) this.s.ftsInsert.run(trackId, trackId, texts.join('\n'));
    this.s.flags.run(all.length > 0 ? 1 : 0, all.some((l) => l.synced) ? 1 : 0, trackId);
  }
}
