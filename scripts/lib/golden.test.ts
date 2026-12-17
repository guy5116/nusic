// The golden set's scoring (testing.md §6) on a tiny made-up set, and phase-3 §3.2's `[auto]`
// criterion on the committed one: skipped until the maintainer has labeled 150 items.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Found } from '../../src/main/downloads/candidates';
import { BAR, draftLabel, evaluate, goldenQueries, GoldenSchema, type GoldenItem } from './golden';

const art = (id: string, title: string, artist: string, durationS: number): Found => ({
  id,
  title,
  channel: `${artist} - Topic`,
  channelId: null,
  durationS,
  artTrack: true,
  artists: [artist],
  tail: null,
  verified: false,
  thumbnail: null,
});
const item = (title: string, artist: string, seconds: number) => ({
  title,
  artists: [artist],
  album: null,
  durationMs: seconds * 1000,
  isrc: null,
  mbid: null,
  location: null,
});
const golden = (
  i: ReturnType<typeof item>,
  found: Found[],
  label: string | null,
  labeledBy: 'draft' | 'human' = 'human',
): GoldenItem => ({
  item: i,
  pages: { [goldenQueries(i)[0] ?? '']: found },
  label,
  labeledBy,
});

describe('the golden set', () => {
  const song = item('Song', 'Low Tide', 200);
  const right = art('aaaaaaaaaaa', 'Song', 'Low Tide', 200);
  const live = art('bbbbbbbbbbb', 'Song (Live)', 'Low Tide', 204);

  it('asks every query the matcher may, and Q1 without its hint', () => {
    expect(goldenQueries(song)).toEqual([
      'Low Tide song "provided to youtube by"',
      'song Low Tide',
      'Low Tide song',
    ]);
  });

  it('drafts the matcher’s own pick, or "none"', async () => {
    expect(await draftLabel(golden(song, [live, right], null, 'draft'))).toBe(right.id);
    expect(await draftLabel(golden(song, [], null, 'draft'))).toBe('none');
  });

  it('scores precision and coverage on human labels only', async () => {
    const s = await evaluate([
      golden(song, [right], right.id), // auto, right
      golden(item('Song', 'Low Tide', 200), [right], 'none'), // auto, but nothing is right
      golden(item('Other', 'Kite Club', 180), [live], 'ccccccccccc'), // not offered
      golden(song, [live], live.id), // review, offered
      golden(song, [right], 'zzzzzzzzzzz', 'draft'), // a draft doesn't count
    ]);
    expect(s).toMatchObject({ labeled: 4, auto: 2, autoRight: 1, findable: 3, offered: 2 });
    expect(s.precision).toBe(0.5);
    expect(s.coverage).toBeCloseTo(2 / 3);
  });

  // phase-3 §3.2 `[auto]`: on ≥ 150 human-labeled items, precision ≥ 98% and coverage ≥ 95%.
  const dir = join(import.meta.dirname, '../../tests/fixtures/golden');
  const items = existsSync(dir)
    ? readdirSync(dir)
        .filter((f) => f.endsWith('.json'))
        .flatMap((f) => GoldenSchema.parse(JSON.parse(readFileSync(join(dir, f), 'utf8'))).items)
    : [];
  const human = items.filter((g) => g.labeledBy === 'human').length;
  it.skipIf(human < BAR.labeled)('meets the bar on the human-labeled set', async () => {
    const s = await evaluate(items);
    expect(s.precision).toBeGreaterThanOrEqual(BAR.precision);
    expect(s.coverage).toBeGreaterThanOrEqual(BAR.coverage);
  });
});
