// The review queue (phase-3 §3.3): the songs an import couldn't match with confidence, each with
// the source entry beside its scored candidates and why each scored what it did (matching.md §4).
import { z } from 'zod';
import { ThumbSchema } from './import';

/** Rows the queue lists at once; the bulk actions reach past them (ADR-171). */
export const REVIEW_LISTED = 10_000;
/** Candidates kept per song: keys 1–5 (the matcher's KEPT). */
export const PICKS = 5;
/** "Accept all at or above": the slider's range and where it starts. */
export const ACCEPT_MIN = 0.5;
export const ACCEPT_DEFAULT = 0.8;

const str = z.string().max(1000);
const dbId = z.number().int().positive();

export const ReviewRowSchema = z.object({
  id: dbId,
  session: z.string().max(100),
  title: str,
  artists: z.array(str).max(50),
  status: z.enum(['review', 'not_found']),
  /** The best candidate's score; null when nothing was found. */
  score: z.number().min(0).max(1).nullable(),
});
export type ReviewRow = z.infer<typeof ReviewRowSchema>;

export const ReviewListSchema = z.object({
  rows: z.array(ReviewRowSchema).max(REVIEW_LISTED),
  /** Every song waiting, listed or not. */
  total: z.number().int().nonnegative(),
});
export type ReviewList = z.infer<typeof ReviewListSchema>;

/** What the matcher stored for a candidate (`match_candidates.explain_json`), as the UI reads it. */
export const ExplainSchema = z.object({
  parts: z
    .array(
      z.object({
        c: z.enum(['title', 'artist', 'duration', 'source', 'album']),
        value: z.number(),
        weight: z.number(),
        note: str.nullable(),
      }),
    )
    .max(5),
  variants: z.array(z.object({ marker: str, side: z.enum(['source', 'candidate']) })).max(50),
  rejected: str.nullable(),
  corroborated: z.enum(['duration', 'isrc', 'album']).nullable(),
  scripts: z.boolean(),
  distrust: z.number(),
});
export type Explain = z.infer<typeof ExplainSchema>;
export const NO_EXPLAIN: Explain = {
  parts: [],
  variants: [],
  rejected: null,
  corroborated: null,
  scripts: false,
  distrust: 0,
};

export const ReviewCandidateSchema = z.object({
  id: dbId,
  title: str,
  channel: str.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** `song`: an art track (ADR-012); `video`: any other upload. */
  kind: z.enum(['song', 'video']),
  score: z.number().min(0).max(1),
  explain: ExplainSchema,
});
export type ReviewCandidate = z.infer<typeof ReviewCandidateSchema>;

export const ReviewItemSchema = z.object({
  id: dbId,
  session: z.string().max(100),
  sessionName: str,
  status: z.enum(['review', 'not_found']),
  title: str,
  artists: z.array(str).max(50),
  album: str.nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  /** What "Search again" starts from. */
  query: z.string().max(200),
  /** Best first: keys 1–5. */
  candidates: z.array(ReviewCandidateSchema).max(PICKS),
});
export type ReviewItem = z.infer<typeof ReviewItemSchema>;

export const ReviewThumbsSchema = z.object({
  thumbs: z.array(z.object({ id: dbId, thumb: ThumbSchema.nullable() })).max(PICKS),
});

/** How a reason reads against the source: it fits, half fits, or counts against. */
export type Mark = 'good' | 'fair' | 'bad';
/** One line of a candidate's score breakdown: `review.why.<key>` with its params. */
export interface Reason {
  key: string;
  params?: Record<string, string | number>;
  mark: Mark;
}

const pct = (v: number): number => Math.round(v * 100);
const mark = (v: number, good: number, fair: number): Mark =>
  v >= good ? 'good' : v >= fair ? 'fair' : 'bad';

/**
 * A candidate's score as short reasons for the review screen (phase-3 §3.3): "Length +2 s ✓",
 * "Art track ✓", "Bracket says live ✗". One per component the score used, then what it lost.
 */
export function reasons(e: Explain): Reason[] {
  const out: Reason[] = [];
  for (const p of e.parts) {
    if (p.c === 'title')
      out.push({ key: 'title', params: { pct: pct(p.value) }, mark: mark(p.value, 0.9, 0.6) });
    else if (p.c === 'artist')
      out.push(
        p.note
          ? { key: 'artist', params: { name: p.note }, mark: mark(p.value, 0.9, 0.6) }
          : { key: 'artistScore', params: { pct: pct(p.value) }, mark: mark(p.value, 0.9, 0.6) },
      );
    else if (p.c === 'duration')
      out.push({ key: 'duration', params: { delta: p.note ?? '' }, mark: mark(p.value, 1, 0.5) });
    else if (p.c === 'source')
      out.push({
        key: p.note === 'art-track' ? 'artTrack' : p.note === 'verified' ? 'verified' : 'upload',
        mark: p.value >= 0.7 ? 'good' : 'fair',
      });
    else out.push({ key: 'album', params: { pct: pct(p.value) }, mark: mark(p.value, 0.9, 0.6) });
  }
  if (e.corroborated === 'isrc') out.push({ key: 'isrc', mark: 'good' });
  if (e.scripts) out.push({ key: 'scripts', mark: 'fair' });
  if (e.rejected === 'duration') out.push({ key: 'tooFar', mark: 'bad' });
  for (const v of e.variants)
    out.push({
      key: v.side === 'candidate' ? 'variant' : 'missing',
      params: { marker: v.marker },
      mark: 'bad',
    });
  if (e.distrust > 0) out.push({ key: 'distrust', params: { pct: pct(e.distrust) }, mark: 'bad' });
  return out;
}
