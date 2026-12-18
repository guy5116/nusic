// Listening-history files (phase-3 §3.7, ADR-451): Spotify's extended and basic streaming
// histories and ListenBrainz's export, shaped as their documentation and export code describe
// them, with made-up songs. Rows that aren't music, or too short, are left out and counted.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { HistoryFileSchema } from '../../shared/history';
import { extendedRow, listenLine } from '../../../tests/fixtures/history';
import { hostileTitles } from '../../../tests/fixtures/hostile';
import { tagText } from '../../shared/sanitize';
import { parseHistory, runHistoryJob } from './files';

const MBID = '0f0e0d0c-0b0a-4908-8706-050403020100';

describe('history files', () => {
  it("reads Spotify's extended streaming history: ends to starts, podcasts and blips left out", () => {
    const r = parseHistory(
      JSON.stringify([
        extendedRow({ ts: '2024-03-01T20:04:00Z', ms: 240_000, track: 'Harbour Lights' }),
        extendedRow({
          ts: '2024-03-01T20:04:20Z',
          ms: 20_000,
          track: 'Northbound',
          reasonEnd: 'fwdbtn',
          skipped: true,
        }),
        extendedRow({ ts: '2024-03-01T20:05:00Z', ms: 900, track: 'Too Short' }),
        extendedRow({ ts: '2024-03-01T21:00:00Z', ms: 1_800_000, track: null }),
        extendedRow({
          ts: '2024-03-01T21:01:00Z',
          ms: 10_000,
          track: 'Tiny',
          reasonEnd: 'trackdone',
        }),
        { ts: 'not a time', ms_played: 50_000, master_metadata_track_name: 'Broken' },
      ]),
    );
    expect(r.ok && HistoryFileSchema.safeParse(r.value).success).toBe(true);
    if (!r.ok) throw new Error(r.error);
    expect(r.value.format).toBe('spotify');
    expect(r.value.skipped).toBe(3);
    expect(r.value.plays).toEqual([
      {
        at: Date.parse('2024-03-01T20:00:00Z'),
        ms: 240_000,
        completed: true,
        skipped: false,
        title: 'Harbour Lights',
        artists: ['The Lanterns'],
        album: 'Early Tapes',
        isrc: null,
        mbid: null,
      },
      expect.objectContaining({ title: 'Northbound', completed: false, skipped: true }),
      // A short song played to its end is a play.
      expect.objectContaining({ title: 'Tiny', completed: true, skipped: false }),
    ]);
  });

  it("reads the account data's basic streaming history, starts to the minute", () => {
    const r = parseHistory(
      JSON.stringify([
        {
          endTime: '2023-01-02 18:21',
          artistName: 'Kite Club',
          trackName: 'Dunes',
          msPlayed: 61_000,
        },
        {
          endTime: '2023-01-02 18:22',
          artistName: 'Kite Club',
          trackName: 'Sand',
          msPlayed: 5_000,
        },
        // The podcast file of the same export.
        { endTime: '2023-01-02 19:00', podcastName: 'A Show', episodeName: 'E1', msPlayed: 60_000 },
      ]),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.value.format).toBe('spotify-basic');
    expect(r.value.skipped).toBe(1);
    expect(r.value.plays.map((p) => [p.at, p.title, p.completed])).toEqual([
      [Date.parse('2023-01-02T18:21:00Z') - 61_000, 'Dunes', true],
      [Date.parse('2023-01-02T18:22:00Z') - 5_000, 'Sand', false],
    ]);
  });

  it("reads ListenBrainz's export, one listen a line, a listen being a whole play", () => {
    const at = Date.UTC(2025, 4, 6, 7, 8, 9);
    const r = parseHistory(
      [
        listenLine({
          at,
          track: 'Some Resolve',
          artist: 'A & B',
          album: 'II',
          durationMs: 402_390,
          mbid: MBID,
        }),
        '',
        listenLine({ at: at + 500_000, track: 'No Length', artist: 'C' }),
        JSON.stringify({ listened_at: at / 1000, track_metadata: { artist_name: 'D' } }),
      ].join('\n'),
    );
    if (!r.ok) throw new Error(r.error);
    expect(r.value.format).toBe('listenbrainz');
    expect(r.value.skipped).toBe(1); // no title
    expect(r.value.plays).toEqual([
      {
        at,
        ms: 402_390,
        completed: true,
        skipped: false,
        title: 'Some Resolve',
        artists: ['A & B'],
        album: 'II',
        isrc: null,
        mbid: MBID,
      },
      expect.objectContaining({ title: 'No Length', ms: 0, album: null, mbid: null }),
    ]);
    // A JSON array of listens, as the API answers, reads the same.
    const arr = parseHistory(`[${listenLine({ at, track: 'X', artist: 'Y' })}]`);
    expect(arr.ok && arr.value.format).toBe('listenbrainz');
  });

  it("tells files that aren't a history apart from ones that can't be read", async () => {
    // Spotify's playlists, ListenBrainz's user.json and feedback: not histories.
    expect(parseHistory('{"playlists": []}')).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNSUPPORTED',
    });
    expect(parseHistory('{"user_id": 1, "username": "x"}\n')).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNSUPPORTED',
    });
    expect(
      parseHistory('{"recording_msid": "x", "score": 1}\n{"recording_msid": "y", "score": 1}'),
    ).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNSUPPORTED',
    });
    expect(parseHistory('[]')).toEqual({ ok: false, error: 'IMPORT_FILE_EMPTY' });
    expect(parseHistory('  ')).toEqual({ ok: false, error: 'IMPORT_FILE_EMPTY' });
    expect(parseHistory('{"listened_at": 1, "track_metadata"')).toEqual({
      ok: false,
      error: 'IMPORT_FILE_UNSUPPORTED',
    });
    const dir = mkdtempSync(join(tmpdir(), 'nusic-history-files-'));
    expect(await runHistoryJob(dir)).toEqual({ ok: false, error: 'IMPORT_FILE_UNREADABLE' });
    const file = join(dir, 'Streaming_History_Audio_2024.json');
    writeFileSync(
      file,
      JSON.stringify([extendedRow({ ts: '2024-03-01T20:04:00Z', ms: 60_000, track: 'A' })]),
    );
    expect(await runHistoryJob(file)).toMatchObject({ ok: true, value: { format: 'spotify' } });
  });

  it('takes hostile values as text, and leaves out times that cannot be', () => {
    const now = Date.now();
    const astral = '🎵'.repeat(1_500);
    const lines = [
      ...hostileTitles.map((title, i) =>
        listenLine({ at: now - (i + 1) * 60_000, track: title, artist: title }),
      ),
      listenLine({ at: now - 1, track: astral, artist: astral }),
      // Milliseconds where seconds belong: the year 55,000.
      JSON.stringify({ listened_at: now, track_metadata: { track_name: 'Far', artist_name: 'X' } }),
      listenLine({ at: now + 2 * 86_400_000, track: 'Tomorrow', artist: 'X' }),
      '{"listened_at": 1709323200, "__proto__": {"polluted": true}, "track_metadata": ' +
        '{"track_name": "Proto", "artist_name": "X", "constructor": {"prototype": {"x": 1}}}}',
    ];
    const r = parseHistory(lines.join('\n'));
    if (!r.ok) throw new Error(r.error);
    // What the utility sends main passes main's check.
    expect(HistoryFileSchema.safeParse(r.value).success).toBe(true);
    const titles = r.value.plays.map((p) => p.title);
    expect(titles).not.toContain('Far');
    expect(titles).not.toContain('Tomorrow');
    expect(titles).toContain('Proto');
    expect(titles.find((x) => x.startsWith('🎵'))).toHaveLength(2_000); // 1,000 code points
    expect(titles.every((x) => tagText(x) === x)).toBe(true); // no controls left to strip
    expect(r.value.skipped).toBe(3); // the empty title and the two times
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
