// Listening-history files for tests (phase-3 §3.7): rows of Spotify's extended streaming history
// and lines of ListenBrainz's export, shaped as their documentation and export code describe them,
// with made-up songs, so tests and screenshots can write an export folder.
/** One row of Spotify's extended streaming history, as the export writes it. */
export const extendedRow = (o: {
  ts: string;
  ms: number;
  track: string | null;
  artist?: string;
  album?: string;
  reasonEnd?: string;
  skipped?: boolean | null;
}): Record<string, unknown> => ({
  ts: o.ts,
  username: 'someone',
  platform: 'linux',
  ms_played: o.ms,
  conn_country: 'NL',
  ip_addr: '192.0.2.1',
  user_agent_decrypted: null,
  master_metadata_track_name: o.track,
  master_metadata_album_artist_name: o.track ? (o.artist ?? 'The Lanterns') : null,
  master_metadata_album_album_name: o.track ? (o.album ?? 'Early Tapes') : null,
  spotify_track_uri: o.track ? 'spotify:track:4uLU6hMCjMI75M1A2tKUQC' : null,
  episode_name: o.track ? null : 'Episode 12',
  episode_show_name: o.track ? null : 'A Show',
  spotify_episode_uri: o.track ? null : 'spotify:episode:0000000000000000000000',
  reason_start: 'trackdone',
  reason_end: o.reasonEnd ?? 'trackdone',
  shuffle: false,
  skipped: o.skipped ?? null,
  offline: false,
  offline_timestamp: 0,
  incognito_mode: false,
});

/** One line of ListenBrainz's export (listens/<year>/<month>.jsonl). */
export const listenLine = (o: {
  at: number;
  track: string;
  artist: string;
  album?: string;
  durationMs?: number;
  mbid?: string;
}): string =>
  JSON.stringify({
    inserted_at: Math.round(o.at / 1000),
    listened_at: o.at / 1000,
    recording_msid: '6e2f2a54-3b6f-4f3e-9d0b-1f0c2a3b4c5d',
    track_metadata: {
      artist_name: o.artist,
      track_name: o.track,
      release_name: o.album ?? null,
      additional_info: {
        ...(o.durationMs === undefined ? {} : { duration_ms: o.durationMs }),
        submission_client: 'Some Player',
      },
      mbid_mapping: o.mbid ? { recording_mbid: o.mbid, recording_name: o.track } : null,
    },
  });
