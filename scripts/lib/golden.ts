// The matcher's golden set (testing.md §6): each item of a real playlist with YouTube's answers
// to every query the matcher may ask, recorded once, and a label naming the right video or
// "none". Labels start as drafts the script computes; only the maintainer marks one human, and
// only human labels count. Replaying the recorded pages runs the real matcher offline.
import { z } from 'zod';
import { FoundSchema, type Found } from '../../src/main/downloads/candidates';
import { matchItem, queriesFor, THRESHOLDS, type Outcome } from '../../src/main/import/matcher';
import { ImportItemSchema, type ImportItem } from '../../src/shared/playlist-import';
import { ok } from '../../src/shared/result';

export const GoldenItemSchema = z.object({
  item: ImportItemSchema,
  /** YouTube's answer to each query asked, by its text. */
  pages: z.record(z.string(), z.array(FoundSchema)),
  /** The right video's ID, "none" when YouTube has no right answer, null when not labeled. */
  label: z.string().nullable(),
  labeledBy: z.enum(['draft', 'human']),
  note: z.string().optional(),
});
export type GoldenItem = z.infer<typeof GoldenItemSchema>;

export const GoldenSchema = z.object({
  version: z.literal(1),
  /** The yt-dlp that answered. */
  ytdlp: z.string(),
  recordedAt: z.number().int(),
  source: z.string(),
  items: z.array(GoldenItemSchema),
});
export type Golden = z.infer<typeof GoldenSchema>;

/** Every query the matcher may ask for an item, and Q1 without its hint (matching.md §3). */
export function goldenQueries(item: ImportItem): string[] {
  return [...new Set([...queriesFor(item), ...queriesFor(item, false)].map((q) => q.text))];
}

/**
 * What is kept of a candidate: the fields the matcher reads. An art track's last credit runs
 * into the album and ℗ line, so only its start is kept; no other description text.
 */
export const TAIL_KEPT = 80;
export const keep = (f: Found): Found => ({
  ...f,
  tail: f.tail === null ? null : f.tail.slice(0, TAIL_KEPT),
  thumbnail: null,
});

/** The matcher on an item's recorded pages: a query not recorded found nothing. */
export async function replay(g: GoldenItem, hint = true): Promise<Outcome> {
  const r = await matchItem(g.item, (q) => Promise.resolve(ok(g.pages[q] ?? [])), {
    thresholds: THRESHOLDS,
    hint,
  });
  if (!r.ok) throw new Error(r.error.code); // a recorded search can't fail
  return r.value;
}

/** A draft label from the matcher's own answer: its pick when it found one, else "none". */
export async function draftLabel(g: GoldenItem): Promise<string> {
  const o = await replay(g);
  return o.verdict === 'not_found' ? 'none' : (o.candidates[0]?.found.id ?? 'none');
}

export interface Score {
  /** Human-labeled items. */
  labeled: number;
  /** Items the matcher accepted, and of those the ones it got right. */
  auto: number;
  autoRight: number;
  /** Items whose right video exists, and of those the ones auto or review offered. */
  findable: number;
  offered: number;
  precision: number;
  coverage: number;
}

/**
 * testing.md §6 and phase-3's criterion: auto-accept precision (auto picks that are right; an
 * auto pick for a "none" item is wrong), and coverage (the right video appears in auto or
 * review). Only human labels count.
 */
export async function evaluate(items: readonly GoldenItem[], hint = true): Promise<Score> {
  const s = { labeled: 0, auto: 0, autoRight: 0, findable: 0, offered: 0 };
  for (const g of items) {
    if (g.labeledBy !== 'human' || g.label === null) continue;
    s.labeled++;
    const o = await replay(g, hint);
    if (o.verdict === 'auto') {
      s.auto++;
      if (o.candidates[0]?.found.id === g.label) s.autoRight++;
    }
    if (g.label !== 'none') {
      s.findable++;
      if (o.verdict !== 'not_found' && o.candidates.some((c) => c.found.id === g.label))
        s.offered++;
    }
  }
  return {
    ...s,
    precision: s.auto === 0 ? 1 : s.autoRight / s.auto,
    coverage: s.findable === 0 ? 1 : s.offered / s.findable,
  };
}

/** phase-3 §3.2's exit criterion. */
export const BAR = { labeled: 150, precision: 0.98, coverage: 0.95 };
export const passes = (s: Score): boolean =>
  s.labeled >= BAR.labeled && s.precision >= BAR.precision && s.coverage >= BAR.coverage;
