// Smart playlists (phase-4 §4.5, ADR-261): rules as JSON, nested AND/OR groups, a sort and an
// optional limit. Main compiles them to parameterized SQL (src/main/library/smart.ts); the rule
// editor builds them. Fields and operators are closed lists, so nothing a user types names SQL.
import { z } from 'zod';

export const TEXT_FIELDS = ['title', 'artist', 'album', 'genre'] as const;
export const NUMBER_FIELDS = ['year', 'duration', 'rating', 'plays', 'skips'] as const;
export const DATE_FIELDS = ['added', 'lastPlayed'] as const;
export const SMART_FIELDS = [...TEXT_FIELDS, ...NUMBER_FIELDS, 'loved', ...DATE_FIELDS] as const;
export type SmartField = (typeof SMART_FIELDS)[number];

export const TEXT_OPS = ['contains', 'notContains', 'is', 'isNot', 'startsWith'] as const;
export const NUMBER_OPS = ['is', 'isNot', 'atLeast', 'atMost'] as const;
export const DATE_OPS = ['inLast', 'notInLast'] as const;
export const DATE_UNITS = ['days', 'weeks', 'months'] as const;

/** Text a rule compares with; longer is never a useful filter. */
export const SMART_TEXT_MAX = 500;
/** Rules in one playlist, all groups counted. */
export const SMART_RULES_MAX = 100;
/** Groups nest at most this deep (the top level is 1). */
export const SMART_DEPTH_MAX = 4;
export const SMART_LIMIT_MAX = 100_000;
/** "Plays in the last 30 days", the Heavy Rotation sort (ADR-262). */
export const RECENT_DAYS = 30;

const TextRuleSchema = z.object({
  field: z.enum(TEXT_FIELDS),
  op: z.enum(TEXT_OPS),
  value: z.string().max(SMART_TEXT_MAX),
});
const NumberRuleSchema = z.object({
  field: z.enum(NUMBER_FIELDS),
  op: z.enum(NUMBER_OPS),
  /** Duration in seconds; rating 0–5 (0: unrated). */
  value: z.number().int().min(0).max(1_000_000_000),
});
const LovedRuleSchema = z.object({
  field: z.literal('loved'),
  op: z.literal('is'),
  value: z.boolean(),
});
const DateRuleSchema = z.object({
  field: z.enum(DATE_FIELDS),
  op: z.enum(DATE_OPS),
  value: z.object({ amount: z.number().int().min(1).max(10_000), unit: z.enum(DATE_UNITS) }),
});
export const SmartRuleSchema = z.union([
  TextRuleSchema,
  NumberRuleSchema.refine((r) => r.field !== 'rating' || r.value <= 5, { path: ['value'] }),
  LovedRuleSchema,
  DateRuleSchema,
]);
export type SmartRule = z.output<typeof SmartRuleSchema>;

export const MatchSchema = z.enum(['all', 'any']);
export type Match = z.output<typeof MatchSchema>;

export interface SmartGroup {
  match: Match;
  rules: (SmartRule | SmartGroup)[];
}
export const SmartGroupSchema: z.ZodType<SmartGroup> = z.lazy(() =>
  z.object({
    match: MatchSchema,
    rules: z.array(z.union([SmartRuleSchema, SmartGroupSchema])).max(SMART_RULES_MAX),
  }),
);

export const isGroup = (r: SmartRule | SmartGroup): r is SmartGroup => 'match' in r;

/** Deepest nesting (1: no subgroups) and the number of rules, groups included. */
export function measure(g: SmartGroup): { depth: number; count: number } {
  let depth = 1;
  let count = 0;
  for (const r of g.rules) {
    count++;
    if (!isGroup(r)) continue;
    const m = measure(r);
    depth = Math.max(depth, m.depth + 1);
    count += m.count;
  }
  return { depth, count };
}

export const SMART_SORTS = [
  'title',
  'artist',
  'album',
  'year',
  'duration',
  'rating',
  'plays',
  'skips',
  'added',
  'lastPlayed',
  'recentPlays',
] as const;
export type SmartSort = (typeof SMART_SORTS)[number];

export const SmartRulesSchema = z
  .object({
    match: MatchSchema,
    rules: z.array(z.union([SmartRuleSchema, SmartGroupSchema])).max(SMART_RULES_MAX),
    sort: z.object({ by: z.enum(SMART_SORTS), desc: z.boolean() }),
    /** At most this many songs, taken in the sort order; null for all. */
    limit: z.number().int().min(1).max(SMART_LIMIT_MAX).nullable(),
  })
  .refine(
    (r) => {
      const m = measure(r);
      return m.depth <= SMART_DEPTH_MAX && m.count <= SMART_RULES_MAX;
    },
    { error: `at most ${String(SMART_RULES_MAX)} rules, nested ${String(SMART_DEPTH_MAX)} deep` },
  );
export type SmartRules = z.output<typeof SmartRulesSchema>;

/** The kind of value a field takes, which decides its operators. */
export function fieldKind(f: SmartField): 'text' | 'number' | 'loved' | 'date' {
  if ((TEXT_FIELDS as readonly string[]).includes(f)) return 'text';
  if ((NUMBER_FIELDS as readonly string[]).includes(f)) return 'number';
  return f === 'loved' ? 'loved' : 'date';
}

/** A fresh rule for `field`, keeping `value` when it suits the field. */
export function ruleFor(field: SmartField, prev?: SmartRule): SmartRule {
  const kind = fieldKind(field);
  const same = prev !== undefined && fieldKind(prev.field) === kind;
  switch (kind) {
    case 'text':
      return same
        ? ({ ...prev, field } as SmartRule)
        : { field: field as (typeof TEXT_FIELDS)[number], op: 'contains', value: '' };
    case 'number':
      return same
        ? ({ ...prev, field } as SmartRule)
        : { field: field as (typeof NUMBER_FIELDS)[number], op: 'atLeast', value: 1 };
    case 'loved':
      return { field: 'loved', op: 'is', value: true };
    case 'date':
      return same
        ? ({ ...prev, field } as SmartRule)
        : {
            field: field as (typeof DATE_FIELDS)[number],
            op: 'inLast',
            value: { amount: 30, unit: 'days' },
          };
  }
}

/** The built-in smart playlists (phase-4 §4.5, ADR-262), made once per library. */
export const BUILTIN_SMART: readonly { key: string; rules: SmartRules }[] = [
  {
    key: 'recentlyAdded',
    rules: {
      match: 'all',
      rules: [{ field: 'added', op: 'inLast', value: { amount: 30, unit: 'days' } }],
      sort: { by: 'added', desc: true },
      limit: null,
    },
  },
  {
    key: 'mostPlayed',
    rules: {
      match: 'all',
      rules: [{ field: 'plays', op: 'atLeast', value: 1 }],
      sort: { by: 'plays', desc: true },
      limit: 25,
    },
  },
  {
    key: 'neverPlayed',
    rules: {
      match: 'all',
      rules: [{ field: 'plays', op: 'is', value: 0 }],
      sort: { by: 'artist', desc: false },
      limit: null,
    },
  },
  {
    key: 'rediscover',
    rules: {
      match: 'all',
      rules: [
        { field: 'loved', op: 'is', value: true },
        { field: 'lastPlayed', op: 'notInLast', value: { amount: 6, unit: 'months' } },
      ],
      sort: { by: 'lastPlayed', desc: false },
      limit: null,
    },
  },
  {
    key: 'heavyRotation',
    rules: {
      match: 'all',
      rules: [{ field: 'lastPlayed', op: 'inLast', value: { amount: RECENT_DAYS, unit: 'days' } }],
      sort: { by: 'recentPlays', desc: true },
      limit: 25,
    },
  },
];

/** What the rule editor starts a new smart playlist with. */
export const NEW_SMART: SmartRules = {
  match: 'all',
  rules: [{ field: 'artist', op: 'contains', value: '' }],
  sort: { by: 'artist', desc: false },
  limit: null,
};
