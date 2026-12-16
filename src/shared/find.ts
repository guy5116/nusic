// Find music (phase-2 §2.6): a song, artist or album typed in, YouTube's candidates back, ranked
// and labelled. Each one is downloaded through the import sheet's look-up and options (§2.5).
import { z } from 'zod';
import { ThumbSchema } from './import';

/** ytdlp-runner.md §1: a search query is at most 200 characters. */
export const QUERY_MAX = 200;
/** Two searches of ten (the hinted and the plain one), each video once. */
export const CANDIDATES_MAX = 20;
/** A YouTube video ID: the only thing a preview or a download from Find music names. */
export const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/u;
export const watchUrl = (id: string): string => `https://www.youtube.com/watch?v=${id}`;

const text = z.string().max(2000);

export const CandidateSchema = z.object({
  id: z.string().regex(VIDEO_ID),
  title: text,
  /** An art track's artists from its description, else the channel (§2.6). */
  artists: z.array(text).max(20),
  durationS: z.number().nonnegative().nullable(),
  /** `song`: an art track, the upload YouTube Music lists (ADR-012); `video`: anything else. */
  kind: z.enum(['song', 'video']),
  /** A live, remix, karaoke… version the query didn't ask for: ranked lower (ADR-141). */
  variant: z.boolean(),
  inLibrary: z.boolean(),
  thumb: ThumbSchema.nullable(),
});
export type Candidate = z.infer<typeof CandidateSchema>;

export const FindResultsSchema = z.object({
  /** The query as the UI sent it, so a late answer to an older search is ignored. */
  query: z.string().max(QUERY_MAX),
  candidates: z.array(CandidateSchema).max(CANDIDATES_MAX),
});
export type FindResults = z.infer<typeof FindResultsSchema>;
