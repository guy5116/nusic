// The LAN remote and party mode (phase-5 §5.5, security.md §6, ADR-350–356).
//
// - Off at every launch; turning it on asks natively (plain HTTP, trusted networks only, the
//   firewall) and it turns itself off after the hours set.
// - Pairing makes a device with a 128-bit token, shown once as a link in a QR code. Only the
//   token's SHA-256 is kept, with the device list, in the secret store.
// - What a device does goes through the command registry, as origin `remote` (an owner) or
//   `guest`, so the dispatcher's allowlist decides. Reads (now playing, Up Next, search, covers)
//   return words and cover hashes only.
// - Guests request songs: queued at once with auto-approve, otherwise kept for the host, with a
//   per-guest hourly limit and, when voting is on, a vote for each other guest who asks.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  SEARCH_SHOWN,
  TOKEN_PARAM,
  UP_NEXT_SHOWN,
  type Role,
  type WireRequest,
  type WireState,
  type WireTrack,
} from '../../remote-web/api';
import type { CommandOrigin } from '../../shared/commands';
import type { EventPayload } from '../../shared/ipc/contract';
import {
  Ipv4Schema,
  RemoteIdSchema,
  RemoteRoleSchema,
  type RemotePairing,
  type RemoteStatus,
} from '../../shared/remote';
import { err, ok, type Result } from '../../shared/result';
import { onMainCommand } from '../commands/dispatcher';
import {
  startRemoteServer,
  type PageFile,
  type RemoteDevice,
  type RemoteServer,
} from '../net/remote-server';

export const DEVICES_SECRET = 'remote.devices';
const HOUR = 3_600_000;
const MINUTE = 60_000;
/** More would outgrow the secret store's schema; remove some first. */
const DEVICES_MAX = 200;

const StoredSchema = z
  .array(
    z.strictObject({
      id: RemoteIdSchema,
      role: RemoteRoleSchema,
      n: z.number().int().positive(),
      hash: z.string().regex(/^[0-9a-f]{64}$/),
      createdAt: z.number().int(),
      lastSeenAt: z.number().int().nullable(),
    }),
  )
  .max(DEVICES_MAX);
type Device = z.output<typeof StoredSchema>[number];

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

const TYPES: Readonly<Record<string, string>> = {
  js: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
};

/**
 * A page's own bundle from the built renderer folder: its index.html and what that loads,
 * following the scripts' relative imports. Nothing else in the folder is served. The remote's
 * page, the Milkdrop frame's (`viz`, ADR-477) or the classic-skin frame's (`skin`, ADR-495).
 */
export async function loadPage(
  rendererDir: string,
  name: 'remote-web' | 'viz' | 'skin' = 'remote-web',
): Promise<Map<string, PageFile>> {
  const html = await readFile(join(rendererDir, name, 'index.html'));
  const out = new Map<string, PageFile>([['/', { body: html, type: 'text/html; charset=utf-8' }]]);
  const names = [...html.toString('utf8').matchAll(/(?:src|href)="\.\.\/assets\/([\w-][\w.-]*)"/g)];
  const queue = names.map((m) => m[1] ?? '');
  for (let name = queue.shift(); name !== undefined; name = queue.shift()) {
    const type = TYPES[name.split('.').pop() ?? ''];
    if (!type || out.has(`/assets/${name}`)) continue;
    const body = await readFile(join(rendererDir, 'assets', name));
    out.set(`/assets/${name}`, { body, type });
    if (name.endsWith('.js'))
      for (const m of body
        .toString('utf8')
        .matchAll(/(?:from|import)\s*\(?\s*"\.\/([\w-][\w.-]*\.js)"/g))
        queue.push(m[1] ?? '');
  }
  return out;
}

/**
 * The machine's IPv4 addresses (from `os.networkInterfaces()`), loopback last: the networks the
 * remote can listen on. IPv6 is left out: phones on home networks reach IPv4 (ADR-354).
 */
export function ipv4Interfaces(
  nets: Readonly<
    Record<
      string,
      readonly { family: string | number; address: string; internal: boolean }[] | undefined
    >
  >,
): { name: string; address: string }[] {
  const out = Object.entries(nets).flatMap(([name, list]) =>
    (list ?? [])
      .filter(
        (n) => (n.family === 'IPv4' || n.family === 4) && Ipv4Schema.safeParse(n.address).success,
      )
      .map((n) => ({ name: name.slice(0, 100), address: n.address, internal: n.internal })),
  );
  return [...out.filter((n) => !n.internal), ...out.filter((n) => n.internal)]
    .slice(0, 64)
    .map(({ name, address }) => ({ name, address }));
}

export type RemoteQuestion =
  | { kind: 'enable'; address: string; name: string; port: number; hours: number }
  | { kind: 'pair'; role: Role };

export interface RemoteDeps {
  secrets: {
    get(name: string): Promise<string | undefined>;
    set(name: string, value: string): Promise<Result<unknown>>;
    readonly unreadable: boolean;
  };
  settings: {
    address(): string | null;
    port(): number;
    autoOffHours(): number;
    autoApprove(): boolean;
    requestsPerHour(): number;
    voting(): boolean;
  };
  /** IPv4 interfaces, loopback last. */
  interfaces(): { name: string; address: string }[];
  page(): Promise<ReadonlyMap<string, PageFile>>;
  strings(): Record<string, string>;
  tracks(ids: readonly number[]): WireTrack[];
  search(query: string): number[];
  art(hash: string, size: number): Promise<Buffer | null>;
  dispatch(id: string, args: unknown, origin: CommandOrigin): Promise<Result<unknown>>;
  playing(): { trackId: number | null; playing: boolean; position: number; upNext: number[] };
  enqueue(trackIds: number[]): void;
  /** A native question (security.md §7); true to go ahead. */
  ask(q: RemoteQuestion): Promise<boolean>;
  /** The status changed: the app asks for it again. */
  changed(): void;
  /** A pairing link for the app to show as a QR code. */
  pairing(p: RemotePairing): void;
  notify(n: EventPayload<'app.notice'>): void;
  log: { warn(...a: unknown[]): void; info(...a: unknown[]): void };
  now(): number;
  schedule(ms: number, fn: () => void): () => void;
}

interface PartyRequest {
  id: number;
  trackId: number;
  /** Guests who asked, first asker first. */
  voters: string[];
}

export type Remote = ReturnType<typeof createRemote>;

export function createRemote(deps: RemoteDeps) {
  let devices: Device[] | null = null;
  let server: RemoteServer | null = null;
  let running: { address: string; until: number; cancel: () => void } | null = null;
  let starting: Promise<Result<unknown>> | null = null;
  let requests: PartyRequest[] = [];
  let nextRequest = 1;
  const asked = new Map<string, number[]>();
  /** What the streams last got, to push only real changes (and seeks). */
  let sent = { sig: '', position: 0, at: 0, playing: false };
  let saving = Promise.resolve();

  async function list(): Promise<Device[]> {
    if (devices) return devices;
    let stored: Device[] = [];
    try {
      stored = StoredSchema.parse(JSON.parse((await deps.secrets.get(DEVICES_SECRET)) ?? '[]'));
    } catch {
      deps.log.warn('remote devices unreadable; none paired');
    }
    devices ??= stored;
    return devices;
  }

  function save(): Promise<Result<unknown>> {
    const value = JSON.stringify(devices ?? []);
    const done = saving.then(() => deps.secrets.set(DEVICES_SECRET, value));
    saving = done.then(() => undefined);
    return done;
  }

  function chosen(): { name: string; address: string } | null {
    const all = deps.interfaces();
    const want = deps.settings.address();
    return want === null
      ? (all.find((i) => i.address !== '127.0.0.1') ?? all[0] ?? null)
      : (all.find((i) => i.address === want) ?? null);
  }

  function wireRequests(
    viewer: RemoteDevice | null,
    tracks: Map<number, WireTrack>,
  ): WireRequest[] {
    return sortedRequests()
      .filter(
        (r) =>
          !viewer ||
          viewer.role === 'owner' ||
          deps.settings.voting() ||
          r.voters.includes(viewer.id),
      )
      .flatMap((r) => {
        const track = tracks.get(r.trackId);
        return track
          ? [
              {
                id: r.id,
                track,
                votes: r.voters.length,
                mine: !!viewer && r.voters.includes(viewer.id),
              },
            ]
          : [];
      });
  }

  const sortedRequests = (): PartyRequest[] =>
    [...requests].sort((a, b) => b.voters.length - a.voters.length || a.id - b.id);

  function state(device: RemoteDevice): WireState {
    const p = deps.playing();
    const up = p.upNext.slice(0, UP_NEXT_SHOWN);
    const ids = [
      ...new Set([
        ...(p.trackId === null ? [] : [p.trackId]),
        ...up,
        ...requests.map((r) => r.trackId),
      ]),
    ];
    const tracks = new Map(deps.tracks(ids).map((t) => [t.id, t]));
    return {
      role: device.role,
      current: p.trackId === null ? null : (tracks.get(p.trackId) ?? null),
      playing: p.playing,
      position: p.position,
      upNext: up.flatMap((id) => tracks.get(id) ?? []),
      requests: wireRequests(device, tracks),
      voting: deps.settings.voting(),
    };
  }

  function auth(token: string): RemoteDevice | null {
    const hash = hashToken(token);
    const d = devices?.find((x) => x.hash === hash);
    if (!d) return null;
    d.lastSeenAt = deps.now();
    return { id: d.id, role: d.role };
  }

  async function start(): Promise<Result<unknown>> {
    const iface = chosen();
    if (!iface) return err('REMOTE_NO_INTERFACE', 'error.remote.noInterface');
    const hours = deps.settings.autoOffHours();
    const port = deps.settings.port();
    if (!(await deps.ask({ kind: 'enable', ...iface, port, hours })))
      return err('CANCELED', 'error.remote.canceled');
    await list();
    const r = await startRemoteServer({
      address: iface.address,
      port,
      page: await deps.page(),
      log: deps.log,
      handlers: {
        auth,
        strings: () => deps.strings(),
        state,
        search: (_d, q) => deps.tracks(deps.search(q).slice(0, SEARCH_SHOWN)),
        art: (hash, size) => deps.art(hash, size),
        command: async (device, cmd) => {
          // A guest is named by the server, never by what it sent (ADR-353).
          const guest = device.role === 'guest';
          const r = await deps.dispatch(
            cmd.id,
            guest ? { ...cmd.args, guest: device.id } : cmd.args,
            guest ? 'guest' : 'remote',
          );
          if (r.ok) kick();
          return r.ok ? { ok: true } : { ok: false, code: r.error.code };
        },
      },
    });
    if (!r.ok) return r;
    server = r.value;
    const until = deps.now() + hours * HOUR;
    const on: { address: string; until: number; cancel: () => void } = {
      address: iface.address,
      until,
      cancel: () => undefined,
    };
    running = on;
    // Timers stand still while the computer sleeps, so the clock decides, checked each minute.
    const tick = (): void => {
      if (running !== on) return;
      const left = until - deps.now();
      if (left > 0) {
        on.cancel = deps.schedule(Math.min(left, MINUTE), tick);
        return;
      }
      void stop().then(() => {
        deps.notify({ level: 'info', messageKey: 'notice.remote.autoOff', params: { hours } });
      });
    };
    tick();
    deps.log.info('remote on', iface.address, server.port);
    deps.changed();
    return ok({});
  }

  async function enable(): Promise<Result<unknown>> {
    if (server) return ok({});
    starting ??= start().finally(() => {
      starting = null;
    });
    return starting;
  }

  async function stop(): Promise<void> {
    const s = server;
    if (!s) return;
    server = null;
    running?.cancel();
    running = null;
    requests = [];
    asked.clear();
    sent = { sig: '', position: 0, at: 0, playing: false };
    await s.close();
    deps.log.info('remote off');
    deps.changed();
    await save(); // when each device was last seen
  }

  /** Pushes the state to the open streams when something shown changed, or the song jumped. */
  function kick(): void {
    if (!server) return;
    const p = deps.playing();
    const now = deps.now();
    const sig = JSON.stringify([
      p.trackId,
      p.playing,
      p.upNext.slice(0, UP_NEXT_SHOWN),
      requests,
      deps.settings.voting(),
    ]);
    const expected = sent.position + (sent.playing ? (now - sent.at) / 1000 : 0);
    if (sig === sent.sig && Math.abs(p.position - expected) < 2) return;
    sent = { sig, position: p.position, at: now, playing: p.playing };
    server.push();
  }

  return {
    async status(): Promise<RemoteStatus> {
      const all = await list();
      const tracks = new Map(deps.tracks(requests.map((r) => r.trackId)).map((t) => [t.id, t]));
      const guests = new Map(all.map((d) => [d.id, d.n]));
      return {
        running:
          server && running
            ? { address: running.address, port: server.port, url: server.url, until: running.until }
            : null,
        interfaces: deps.interfaces(),
        devices: all.map(({ id, role, n, createdAt, lastSeenAt }) => ({
          id,
          role,
          n,
          createdAt,
          lastSeenAt,
        })),
        requests: sortedRequests().flatMap((r) => {
          const t = tracks.get(r.trackId);
          const guest = guests.get(r.voters[0] ?? '');
          return t && guest
            ? [
                {
                  id: r.id,
                  trackId: r.trackId,
                  title: t.title,
                  artist: t.artist,
                  guest,
                  votes: r.voters.length,
                },
              ]
            : [];
        }),
        secretsUnreadable: deps.secrets.unreadable,
      };
    },

    enable,
    stop,
    kick,

    async pair(role: Role): Promise<Result<unknown>> {
      const on = await enable();
      if (!on.ok) return on.error.code === 'CANCELED' ? ok({}) : on;
      if (!(await deps.ask({ kind: 'pair', role }))) return ok({});
      const url = server?.url;
      if (!url) return err('REMOTE_OFF', 'error.remote.off');
      const all = await list();
      if (all.length >= DEVICES_MAX) return err('REMOTE_TOO_MANY', 'error.remote.tooMany');
      const token = randomBytes(16).toString('base64url');
      const n = Math.max(0, ...all.filter((d) => d.role === role).map((d) => d.n)) + 1;
      const device: Device = {
        id: randomUUID().replaceAll('-', ''),
        role,
        n,
        hash: hashToken(token),
        createdAt: deps.now(),
        lastSeenAt: null,
      };
      all.push(device);
      const saved = await save();
      if (!saved.ok) {
        devices = all.filter((d) => d !== device);
        return saved;
      }
      deps.pairing({ url: `${url}#${TOKEN_PARAM}=${token}`, role, n });
      deps.changed();
      return ok({});
    },

    async revoke(id: string): Promise<Result<unknown>> {
      const all = await list();
      devices = all.filter((d) => d.id !== id);
      server?.drop(id);
      // Its votes go with it; a request others voted for stays, theirs now.
      requests = requests.flatMap((r) => {
        const voters = r.voters.filter((v) => v !== id);
        return voters.length === 0 ? [] : [{ ...r, voters }];
      });
      asked.delete(id);
      kick();
      deps.changed();
      return save();
    },

    /** A guest's request (or vote): `guest` is the device the server authenticated. */
    request(guest: string, trackId: number): Result<unknown> {
      if (!server) return err('REMOTE_OFF', 'error.remote.off');
      const track = deps.tracks([trackId])[0];
      if (!track) return err('PARTY_UNKNOWN_TRACK', 'error.party.unknownTrack');
      const now = deps.now();
      const times = (asked.get(guest) ?? []).filter((t) => now - t < HOUR);
      if (times.length >= deps.settings.requestsPerHour())
        return err('PARTY_RATE_LIMITED', 'error.party.rateLimited');
      const waiting = requests.find((r) => r.trackId === trackId);
      if (waiting && (waiting.voters.includes(guest) || !deps.settings.voting()))
        return err('PARTY_ALREADY', 'error.party.already');
      asked.set(guest, [...times, now]);
      if (waiting) waiting.voters.push(guest);
      else if (deps.settings.autoApprove()) deps.enqueue([trackId]);
      else {
        requests.push({ id: nextRequest++, trackId, voters: [guest] });
        deps.notify({
          level: 'info',
          messageKey: 'notice.party.request',
          params: { title: track.title },
        });
      }
      deps.changed();
      kick();
      return ok({});
    },

    answer(id: number, approve: boolean): Result<unknown> {
      const r = requests.find((x) => x.id === id);
      if (!r) return err('PARTY_NO_REQUEST', 'error.party.noRequest');
      requests = requests.filter((x) => x !== r);
      if (approve) deps.enqueue([r.trackId]);
      deps.changed();
      kick();
      return ok({});
    },
  };
}

export function registerRemoteCommands(remote: Remote): void {
  onMainCommand('remote.enable', async () => {
    const r = await remote.enable();
    return !r.ok && r.error.code === 'CANCELED' ? ok({}) : r;
  });
  onMainCommand('remote.disable', () => remote.stop());
  onMainCommand('remote.pair', ({ role }) => remote.pair(role));
  onMainCommand('remote.revoke', ({ id }) => remote.revoke(id));
  // Only the remote's server names a guest (ADR-353): from anywhere else there is none.
  onMainCommand('party.request', ({ trackId, guest }, origin) =>
    origin === 'guest' && guest !== undefined
      ? remote.request(guest, trackId)
      : err('PARTY_GUESTS_ONLY', 'error.party.guestsOnly'),
  );
  onMainCommand('party.approve', ({ id }) => remote.answer(id, true));
  onMainCommand('party.decline', ({ id }) => remote.answer(id, false));
}
