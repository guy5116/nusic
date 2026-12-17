// What import tests share: the parser utility run in-process (the same messages, the same
// validation) and a library record for a made-up song of playlists.ts.
import { EventEmitter } from 'node:events';
import { planLibrary, planRecords } from '../../scripts/lib/library-plan';
import { runParseJob, type ParseJob } from '../../src/main/import/formats';
import type { ParserChild } from '../../src/main/import/parser';
import type { ScanRecord } from '../../src/shared/scanner-protocol';
import type { Song } from './playlists';

/** The parser utility, in-process: the same messages, the same validation. */
export function inProcessParser(): ParserChild {
  const events = new EventEmitter();
  return {
    postMessage(job: ParseJob) {
      void runParseJob(job).then((r) => events.emit('message', r));
    },
    on(event: 'message' | 'exit', listener: (x: never) => void) {
      events.on(event, listener as (x: unknown) => void);
      return events;
    },
    kill: () => true,
  };
}

/** A ScanRecord for one made-up song, from the library plan's shape. */
const base = planRecords(planLibrary(1))[0] as ScanRecord & {
  tags: NonNullable<ScanRecord['tags']>;
};
export const songRecord = (s: Song, i: number): ScanRecord => ({
  ...base,
  rel: `${s.artist}/${s.title}.mp3`,
  size: 50_000 + i,
  tags: {
    ...base.tags,
    title: s.title,
    artist: s.artist,
    album: s.album,
    durationMs: s.durationMs,
  },
});
