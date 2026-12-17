// The equalizer (phase-4 §4.3): a filter list and a preamp, shared by main (presets, AutoEQ
// import), the engine (BiquadFilterNodes) and the UI (sliders and the filter table).
import { z } from 'zod';
import { err, ok, type Result } from './result';

/** The graphic EQ's ten octave bands, 31 Hz to 16 kHz. */
export const GRAPHIC_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const;
/** One octave wide. */
export const GRAPHIC_Q = Math.SQRT2;
/** A graphic band's range, ±dB. */
export const BAND_DB = 12;
export const FILTERS_MAX = 32;
export const PRESET_NAME_MAX = 100;

export const FILTER_TYPES = ['peaking', 'lowshelf', 'highshelf'] as const;
export const FilterSchema = z.strictObject({
  type: z.enum(FILTER_TYPES),
  freq: z.number().min(10).max(22_000),
  gain: z.number().min(-30).max(30),
  q: z.number().min(0.1).max(30),
});
export type Filter = z.output<typeof FilterSchema>;

export const EqKindSchema = z.enum(['graphic', 'parametric']);
export type EqKind = z.output<typeof EqKindSchema>;

/** A graphic EQ is the ten bands, in order, each within ±12 dB. */
export const isGraphic = (filters: readonly Filter[]): boolean =>
  filters.length === GRAPHIC_FREQS.length &&
  filters.every(
    (f, i) =>
      f.type === 'peaking' &&
      f.freq === GRAPHIC_FREQS[i] &&
      f.q === GRAPHIC_Q &&
      Math.abs(f.gain) <= BAND_DB,
  );

export const FiltersSchema = z.array(FilterSchema).max(FILTERS_MAX);

/** An edit of the equalizer: graphic filters must be the ten bands. */
export const EqEditSchema = z
  .strictObject({ kind: EqKindSchema, filters: FiltersSchema })
  .refine((e) => e.kind !== 'graphic' || isGraphic(e.filters));

export const EqPresetSchema = z.object({
  id: z.number().int().positive(),
  /** A built-in preset's name is its i18n key under `eq.preset.` (ADR-241). */
  name: z.string().max(PRESET_NAME_MAX),
  kind: EqKindSchema,
  filters: FiltersSchema,
  /** The preamp a file asked for (AutoEQ); auto-preamp applies on top (`preampOf`). */
  preampDb: z.number().min(-60).max(0),
  builtin: z.boolean(),
});
export type EqPreset = z.output<typeof EqPresetSchema>;

/** What the engine applies: null is off. */
export const EqSchema = z.object({ filters: FiltersSchema, preampDb: z.number().min(-60).max(0) });
export type Eq = z.output<typeof EqSchema>;

export const graphic = (gains: readonly number[]): Filter[] =>
  GRAPHIC_FREQS.map((freq, i) => ({ type: 'peaking', freq, gain: gains[i] ?? 0, q: GRAPHIC_Q }));

type Coeffs = [number, number, number];

/**
 * A filter's gain in dB at `f` Hz: Web Audio's BiquadFilterNode formulas (Audio EQ Cookbook;
 * shelves at slope 1, ignoring Q), at 48 kHz.
 */
function filterDb(x: Filter, f: number): number {
  const rate = 48_000;
  const w0 = (2 * Math.PI * Math.min(x.freq, rate / 2 - 1)) / rate;
  const A = 10 ** (x.gain / 40);
  const cos = Math.cos(w0);
  let b: Coeffs;
  let a: Coeffs;
  if (x.type === 'peaking') {
    const al = Math.sin(w0) / (2 * x.q);
    b = [1 + al * A, -2 * cos, 1 - al * A];
    a = [1 + al / A, -2 * cos, 1 - al / A];
  } else {
    const s = Math.sin(w0) * Math.SQRT2 * Math.sqrt(A); // 2·√A·α at slope 1
    const lo = x.type === 'lowshelf' ? 1 : -1;
    b = [
      A * (A + 1 - lo * (A - 1) * cos + s),
      lo * 2 * A * (A - 1 - lo * (A + 1) * cos),
      A * (A + 1 - lo * (A - 1) * cos - s),
    ];
    a = [
      A + 1 + lo * (A - 1) * cos + s,
      -lo * 2 * (A - 1 + lo * (A + 1) * cos),
      A + 1 + lo * (A - 1) * cos - s,
    ];
  }
  const w = (2 * Math.PI * f) / rate;
  const mag = (c: Coeffs): number =>
    Math.hypot(
      c[0] + c[1] * Math.cos(w) + c[2] * Math.cos(2 * w),
      c[1] * Math.sin(w) + c[2] * Math.sin(2 * w),
    );
  return 20 * Math.log10(mag(b) / mag(a));
}

/** The EQ's gain in dB at `f` Hz: its filters in series. */
export const responseDb = (filters: readonly Filter[], f: number): number =>
  filters.reduce((sum, x) => sum + filterDb(x, f), 0);

/** 20 Hz to 20 kHz in 1/48 octaves, and each filter's own frequency, where a peak is highest. */
const probes = (filters: readonly Filter[]): number[] => [
  ...Array.from({ length: 480 }, (_, i) => 20 * 2 ** (i / 48)),
  ...filters.map((x) => x.freq),
];

/**
 * Auto-preamp (phase-4 §4.3): −(largest positive gain) of the whole EQ's response rather than of
 * one band, so boosts that overlap are covered too (ADR-245).
 */
export const autoPreamp = (filters: readonly Filter[]): number =>
  -Math.max(0, ...probes(filters).map((f) => responseDb(filters, f)));

/** The preamp the engine applies: the file's own, or auto-preamp if that is lower. */
export const preampOf = (p: Pick<EqPreset, 'filters' | 'preampDb'>): number =>
  Math.min(p.preampDb, autoPreamp(p.filters));

/** Built-in graphic presets, 31 Hz → 16 kHz in dB. Names are i18n keys under `eq.preset.`. */
export const BUILTIN_PRESETS: readonly { name: string; gains: readonly number[] }[] = [
  { name: 'flat', gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { name: 'bassBoost', gains: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0] },
  { name: 'bassCut', gains: [-6, -5, -4, -2, 0, 0, 0, 0, 0, 0] },
  { name: 'trebleBoost', gains: [0, 0, 0, 0, 0, 0, 2, 4, 5, 6] },
  { name: 'vocal', gains: [-2, -2, -1, 1, 3, 4, 3, 1, 0, -1] },
  { name: 'loudness', gains: [5, 4, 2, 0, -1, -1, 0, 2, 4, 5] },
];

/** The largest ParametricEQ.txt read (it is a few hundred bytes). */
export const AUTOEQ_MAX_BYTES = 64 * 1024;

const TYPES: Record<string, Filter['type']> = {
  PK: 'peaking',
  PEQ: 'peaking',
  LSC: 'lowshelf',
  LS: 'lowshelf',
  HSC: 'highshelf',
  HS: 'highshelf',
};
const num = String.raw`(-?\d+(?:\.\d+)?)`;
const FILTER_LINE = new RegExp(
  String.raw`^Filter\s*\d*\s*:\s*(ON|OFF)\s+([A-Z]+)\s+Fc\s+${num}\s*Hz\s+Gain\s+${num}\s*dB(?:\s+Q\s+${num})?$`,
  'i',
);
const PREAMP_LINE = new RegExp(String.raw`^Preamp\s*:\s*${num}\s*dB$`, 'i');

/**
 * AutoEQ's `ParametricEQ.txt` (Equalizer APO's syntax): a `Preamp:` line and `Filter N: ON PK
 * Fc 105 Hz Gain 5.5 dB Q 0.70` lines, peaking and shelves (ADR-242). Blank lines and `#`
 * comments are skipped, OFF filters too; anything else refuses the file with its line number.
 */
export function parseParametricEq(text: string): Result<{ filters: Filter[]; preampDb: number }> {
  const filters: Filter[] = [];
  let preampDb = 0;
  // trim() also drops a BOM (U+FEFF is whitespace to JavaScript).
  const lines = text.split(/\r?\n/);
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    // `detail` is the line number, which the notice shows.
    const bad = err('EQ_UNREADABLE', 'error.eq.unreadable', String(i + 1));
    const pre = PREAMP_LINE.exec(line);
    if (pre) {
      preampDb = Math.min(0, Math.max(-60, Number(pre[1])));
      continue;
    }
    const m = FILTER_LINE.exec(line);
    const type = TYPES[m?.[2]?.toUpperCase() ?? ''];
    if (!m || !type) return bad;
    if (m[1]?.toUpperCase() === 'OFF') continue;
    // Web Audio's shelves have a fixed slope, Q 0.707 (ADR-242); peaking filters need a Q.
    const q = m[5] === undefined ? (type === 'peaking' ? NaN : Math.SQRT1_2) : Number(m[5]);
    const f = FilterSchema.safeParse({ type, freq: Number(m[3]), gain: Number(m[4]), q });
    if (!f.success) return bad;
    filters.push(f.data);
  }
  if (filters.length === 0) return err('EQ_EMPTY', 'error.eq.empty');
  if (filters.length > FILTERS_MAX) return err('EQ_TOO_MANY', 'error.eq.tooMany');
  return ok({ filters, preampDb });
}
