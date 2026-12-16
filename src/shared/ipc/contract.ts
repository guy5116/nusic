// The one typed IPC contract (architecture.md §4). Preload APIs are generated from it, and main
// validates every request against it. `windows` is each channel's per-window allowlist.
import { z } from 'zod';
import {
  DeckReportSchema,
  MediaActionSchema,
  QueueSnapshotSchema,
  TrackMetaSchema,
  TrackSummarySchema,
} from '../player';
import { CoverHashSchema, CoverResultSchema } from '../covers';
import type { Result } from '../result';
import { IssueReasonSchema } from '../scanner-protocol';
import type { WindowKind } from '../windows';

interface RequestDef {
  readonly input: z.ZodType;
  readonly output: z.ZodType;
  readonly windows: readonly WindowKind[];
}

interface EventDef {
  readonly payload: z.ZodType;
  readonly windows: readonly WindowKind[];
}

const empty = z.object({});
const id = z.string().min(1).max(100);

export const AppInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
  electron: z.string(),
  chrome: z.string(),
  node: z.string(),
  platform: z.string(),
  flavor: z.enum(['dev', 'release', 'e2e']),
});

const int = z.number().int();

export const ScanProgressSchema = z.object({
  rootId: int,
  phase: z.enum(['walking', 'parsing', 'done', 'failed']),
  done: int,
  total: int,
});

/** A library folder as the UI sees it. `path` is for display only (home shown as `~`). */
export const RootInfoSchema = z.object({
  id: int,
  name: z.string(),
  path: z.string(),
  mode: z.enum(['managed', 'watched', 'portable']),
  tracks: int,
  missing: int,
  issues: int,
  available: z.boolean(),
  watch: z.enum(['native', 'periodic', 'off']),
  watchReason: z.enum(['network', 'limit']).nullable(),
  scan: ScanProgressSchema.nullable(),
  /** The last scan gave up after repeated scanner crashes. */
  scanFailed: z.boolean(),
  lastScan: z
    .object({
      at: int,
      ms: int,
      total: int,
      added: int,
      updated: int,
      moved: int,
      missing: int,
      failed: int,
      changes: int,
    })
    .nullable(),
});

export const DiagnosticsSchema = z.object({
  versions: AppInfoSchema,
  secrets: z.object({ backend: z.string(), weak: z.boolean() }),
  db: z.object({
    schemaVersion: z.number().int(),
    minAppVersion: z.string(),
    tracks: z.number().int(),
    albums: z.number().int(),
    artists: z.number().int(),
    sizeBytes: z.number().int(),
    journalMode: z.string(),
    backups: z.number().int(),
  }),
  library: z.object({
    roots: int,
    watched: int,
    /** Roots rescanned on a timer instead of watched, and why (phase-1 §1.1). */
    periodic: z.array(z.object({ name: z.string(), reason: z.enum(['network', 'limit']) })),
    /** Covers by thumbnail state (phase-1 §1.2). */
    covers: z.object({ ready: int, pending: int, failed: int }),
  }),
});

export const NoticeSchema = z.object({
  level: z.enum(['info', 'warning', 'error']),
  messageKey: z.string(),
  params: z.record(z.string(), z.string()).optional(),
});

/** resources/licenses/third-party.json, written by scripts/licenses.ts. */
export const NoticesSchema = z.object({
  packages: z.array(
    z.object({
      name: z.string(),
      version: z.string(),
      license: z.string(),
      text: z.number().int().nonnegative(),
    }),
  ),
  texts: z.array(z.string()),
});

export const requests = {
  'app.info': { input: empty, output: AppInfoSchema, windows: ['ui', 'mini'] },
  'commands.dispatch': {
    input: z.object({ id, args: z.unknown(), origin: z.enum(['palette', 'keybinding', 'menu']) }),
    output: empty,
    windows: ['ui', 'mini'],
  },
  'settings.getAll': {
    input: empty,
    output: z.record(z.string(), z.unknown()),
    windows: ['ui', 'mini', 'engine'],
  },
  'settings.set': { input: z.object({ id, value: z.unknown() }), output: empty, windows: ['ui'] },
  'settings.reset': { input: z.object({ id }), output: empty, windows: ['ui'] },
  'diagnostics.get': { input: empty, output: DiagnosticsSchema, windows: ['ui'] },
  'about.licenses': { input: empty, output: NoticesSchema, windows: ['ui'] },
  /** The queue as the UI mirrors it; later changes arrive as `player.changed`. */
  'player.snapshot': { input: empty, output: QueueSnapshotSchema, windows: ['ui', 'mini'] },
  /** The engine's deck state: on play, pause, seek, end, error, volume, and every 5 s. */
  'player.report': { input: DeckReportSchema, output: empty, windows: ['engine'] },
  /** An OS media control action; main dispatches it with origin `mpris` or `smtc` (ADR-007). */
  'player.mediaAction': { input: MediaActionSchema, output: empty, windows: ['engine'] },
  /** Display metadata by track ID; unknown IDs are left out. */
  'library.trackSummaries': {
    input: z.object({ ids: z.array(z.number().int().positive()).max(500) }),
    output: z.object({ tracks: z.array(TrackSummarySchema) }),
    windows: ['ui', 'mini'],
  },
  'library.roots': {
    input: empty,
    output: z.object({ roots: z.array(RootInfoSchema), tracks: int, hasManaged: z.boolean() }),
    windows: ['ui'],
  },
  /** Newest albums, until 1.3's views. `art` is a cover hash with thumbnails, or null. */
  'library.recentAlbums': {
    input: z.object({ limit: int.min(1).max(50) }),
    output: z.object({
      albums: z.array(
        z.object({
          id: int,
          title: z.string(),
          artist: z.string().nullable(),
          art: CoverHashSchema.nullable(),
        }),
      ),
    }),
    windows: ['ui'],
  },
  /** The tasks window's thumbnails (or failure) for the cover main sent it. */
  'covers.done': { input: CoverResultSchema, output: empty, windows: ['tasks'] },
  /** The "Couldn't import" list across active roots. */
  'library.issues': {
    input: z.object({ offset: int.min(0), limit: int.min(1).max(500) }),
    output: z.object({
      total: int,
      rows: z.array(z.object({ rootId: int, path: z.string(), reason: IssueReasonSchema })),
    }),
    windows: ['ui'],
  },
} as const satisfies Record<string, RequestDef>;

export const events = {
  /** A command for the receiving window to execute (main is the dispatcher). */
  'commands.run': {
    payload: z.object({ id, args: z.unknown() }),
    windows: ['ui', 'mini', 'engine'],
  },
  'settings.changed': {
    payload: z.object({ id, value: z.unknown() }),
    windows: ['ui', 'mini', 'engine'],
  },
  'app.notice': { payload: NoticeSchema, windows: ['ui'] },
  'player.changed': { payload: QueueSnapshotSchema, windows: ['ui', 'mini'] },
  /** Main tells the engine which track to load; `seq` comes back in every report. */
  'player.load': {
    payload: z.object({
      seq: z.number().int().nonnegative(),
      trackId: z.number().int().positive().nullable(),
      position: z.number().nonnegative(),
      play: z.boolean(),
      /** The library's duration, which wins over the element's estimate (ADR-018). */
      durationMs: z.number().int().positive().nullable(),
      /** VBR MP3 or Vorbis: positions after a seek are approximate (ADR-018, ADR-046). */
      approximateSeek: z.boolean(),
      /** For OS media controls; null for a track the library does not know. */
      meta: TrackMetaSchema.nullable(),
    }),
    windows: ['engine'],
  },
  /** Output state for a (re)started engine: restored volume and mute, and the device cap. */
  'player.output': {
    payload: z.object({
      volume: z.number().min(0).max(1),
      muted: z.boolean(),
      cap: z.number().min(0).max(1),
    }),
    windows: ['engine'],
  },
  'library.scan': { payload: ScanProgressSchema, windows: ['ui'] },
  /** Main → tasks window: decode these original cover bytes and make thumbnails. */
  'covers.decode': {
    payload: z.object({
      hash: CoverHashSchema,
      bytes: z.custom<Uint8Array>((b) => b instanceof Uint8Array),
    }),
    windows: ['tasks'],
  },
  'library.changed': {
    payload: z.object({ kinds: z.array(z.enum(['tracks', 'albums', 'artists', 'playlists'])) }),
    windows: ['ui'],
  },
} as const satisfies Record<string, EventDef>;

export type Requests = typeof requests;
export type RequestChannel = keyof Requests;
export type RequestInput<C extends RequestChannel> = z.input<Requests[C]['input']>;
export type RequestOutput<C extends RequestChannel> = z.output<Requests[C]['output']>;

export type Events = typeof events;
export type EventName = keyof Events;
export type EventPayload<E extends EventName> = z.output<Events[E]['payload']>;

type DomainOf<C> = C extends `${infer D}.${string}` ? D : never;
type MethodOf<C, D extends string> = C extends `${D}.${infer M}` ? M : never;

/** The `window.nusic` API every preload exposes (filtered per window at runtime). */
export type NusicApi = {
  [D in DomainOf<RequestChannel>]: {
    [C in RequestChannel as MethodOf<C, D>]: (
      input: RequestInput<C>,
    ) => Promise<Result<RequestOutput<C>>>;
  };
} & {
  on<E extends EventName>(event: E, cb: (payload: EventPayload<E>) => void): () => void;
};

/** IPC channel names used on the wire. */
export const EVENT_CHANNEL = 'nusic:event';
export const PORT_CHANNEL = 'nusic:engine-port';
export { PORT_MESSAGE_TYPE as PORT_MESSAGE } from '../engine-protocol';

export function channelsFor(kind: WindowKind): { requests: RequestChannel[]; events: EventName[] } {
  const allowed = (w: readonly WindowKind[]): boolean => w.includes(kind);
  return {
    requests: (Object.keys(requests) as RequestChannel[]).filter((c) =>
      allowed(requests[c].windows),
    ),
    events: (Object.keys(events) as EventName[]).filter((e) => allowed(events[e].windows)),
  };
}
