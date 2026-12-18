// Discord Rich Presence (phase-5 §5.6, ADR-361): the song's title and artist, sent to the Discord
// app on this computer over its local IPC socket (a Unix socket, or a named pipe on Windows), in
// the documented framing: a little-endian u32 opcode and u32 length, then JSON. No library, no
// network: Discord itself shows the activity to the user's friends. It lives in src/main/net
// because it opens a socket.
import { randomUUID } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { connect, type Socket } from 'node:net';
import { join } from 'node:path';
import { z } from 'zod';

export const OP = { handshake: 0, frame: 1, close: 2, ping: 3, pong: 4 } as const;

/** The parts of Discord's frames Nusic reads; the rest (READY's user, errors) is only logged. */
const Inbound = z.object({ cmd: z.string().optional(), evt: z.string().nullable().optional() });

/** Larger frames are refused: Discord's are a few KB (READY carries the user). */
const MAX_FRAME = 64 * 1024;
const HANDSHAKE_TIMEOUT_MS = 5_000;
/** While a song plays and Discord isn't reachable, it is looked for again this often. */
const RETRY_MS = 30_000;
/** Discord wants 2–128 characters in `details` and `state`. */
const FIELD_MAX = 128;
/** "Listening to …" (ActivityType 2, allowed through SET_ACTIVITY). */
const LISTENING = 2;

export function encodeFrame(op: number, payload: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const head = Buffer.alloc(8);
  head.writeUInt32LE(op, 0);
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body]);
}

export interface Frame {
  op: number;
  payload: unknown;
}

/** The whole frames at the start of `buf` and what is left over. Throws on an oversized frame or bad JSON. */
export function decodeFrames(buf: Buffer): { frames: Frame[]; rest: Buffer } {
  const frames: Frame[] = [];
  let at = 0;
  while (buf.length - at >= 8) {
    const op = buf.readUInt32LE(at);
    const length = buf.readUInt32LE(at + 4);
    if (length > MAX_FRAME) throw new Error('discord frame too large');
    if (buf.length - at - 8 < length) break;
    frames.push({ op, payload: JSON.parse(buf.toString('utf8', at + 8, at + 8 + length)) });
    at += 8 + length;
  }
  return { frames, rest: buf.subarray(at) };
}

/**
 * Where the Discord app listens: `discord-ipc-0` to `-9` in the runtime folder (and the Flatpak
 * and Snap apps' folders under it), or the pipes of those names on Windows.
 */
export function ipcPaths(platform: NodeJS.Platform, env: NodeJS.ProcessEnv): string[] {
  const n = Array.from({ length: 10 }, (_, i) => `discord-ipc-${String(i)}`);
  if (platform === 'win32') return n.map((name) => `\\\\?\\pipe\\${name}`);
  const base = env.XDG_RUNTIME_DIR ?? env.TMPDIR ?? env.TMP ?? env.TEMP ?? '/tmp';
  const dirs = [base, join(base, 'app', 'com.discordapp.Discord'), join(base, 'snap.discord')];
  return dirs.flatMap((d) => n.map((name) => join(d, name)));
}

/** What Discord shows: the title and the artist, nothing else (ADR-361). */
export interface Activity {
  details?: string;
  state?: string;
}

/** At most 128 UTF-16 units, at least 2 (a lone character gets a zero-width space). */
function field(s: string | null): string | undefined {
  const v = s?.trim();
  if (!v) return undefined;
  if (v.length > FIELD_MAX) {
    let out = '';
    for (const ch of v) {
      if (out.length + ch.length > FIELD_MAX - 1) break;
      out += ch;
    }
    return `${out}…`;
  }
  return v.length < 2 ? `${v}\u200b` : v;
}

/**
 * The activity for a song: its title and artist. A title that is only the file's name (the song
 * has no title tag) is left out, so no file name ever reaches Discord. Nothing to show: null.
 */
export function activityFor(t: {
  title: string | null;
  artist: string | null;
  titleIsFileName: boolean;
}): Activity | null {
  const details = t.titleIsFileName ? undefined : field(t.title);
  const state = field(t.artist);
  if (!details && !state) return null;
  return { ...(details ? { details } : {}), ...(state ? { state } : {}) };
}

export interface PresenceDeps {
  clientId: string;
  paths: readonly string[];
  pid: number;
  retryMs?: number;
  log: { info(msg: string): void; warn(msg: string, e?: unknown): void };
  /** Each frame sent but pongs, by its size: Network Activity's row (phase-5 §5.7, ADR-377). */
  record?: (bytes: number) => void;
}

export type Presence = ReturnType<typeof discordPresence>;

/** Discord's presence; null while there is no application ID, so nothing ever connects (ADR-360). */
export function presenceFor(
  appId: string,
  paths: readonly string[],
  log: PresenceDeps['log'],
  record?: PresenceDeps['record'],
): Presence | null {
  return appId === ''
    ? null
    : discordPresence({
        clientId: appId,
        paths,
        pid: process.pid,
        log,
        ...(record ? { record } : {}),
      });
}

/**
 * Keeps Discord showing `set`'s activity. It connects only to show one, looks again every 30 s
 * while Discord can't be reached, and clears the activity (an empty SET_ACTIVITY) before it
 * disconnects. Discord also clears it when this process ends.
 */
export function discordPresence(deps: PresenceDeps) {
  const retryMs = deps.retryMs ?? RETRY_MS;
  let socket: Socket | null = null;
  let ready = false;
  let want: Activity | null = null;
  /** What Discord shows now, as sent on this connection; undefined: nothing sent yet. */
  let shown: string | undefined;
  let connecting = false;
  let retry: NodeJS.Timeout | undefined;
  let stopped = false;

  function send(op: number, payload: unknown): void {
    if (!socket) return;
    const frame = encodeFrame(op, payload);
    socket.write(frame);
    if (op !== OP.pong) deps.record?.(frame.byteLength);
  }

  function flush(): void {
    if (!socket || !ready) return;
    const key = JSON.stringify(want);
    if (key === shown) return;
    shown = key;
    send(OP.frame, {
      cmd: 'SET_ACTIVITY',
      args: want ? { pid: deps.pid, activity: { type: LISTENING, ...want } } : { pid: deps.pid },
      nonce: randomUUID(),
    });
  }

  function scheduleRetry(): void {
    if (stopped || want === null || retry) return;
    retry = setTimeout(() => {
      retry = undefined;
      sync();
    }, retryMs);
    retry.unref();
  }

  async function open(path: string): Promise<Socket | null> {
    // Without XDG_RUNTIME_DIR the sockets sit in a shared /tmp: only this user's own counts.
    if (process.platform !== 'win32') {
      const st = await lstat(path).catch(() => null);
      if (!st?.isSocket() || st.uid !== process.getuid?.()) return null;
    }
    return new Promise((resolve) => {
      const s = connect(path);
      const fail = (): void => {
        s.destroy();
        resolve(null);
      };
      s.once('error', fail);
      s.once('connect', () => {
        s.off('error', fail);
        resolve(s);
      });
    });
  }

  async function start(): Promise<void> {
    connecting = true;
    let s: Socket | null = null;
    for (const path of deps.paths) {
      s = await open(path);
      if (s) break;
    }
    connecting = false;
    if (!s) {
      scheduleRetry();
      return;
    }
    if (stopped || want === null) {
      s.destroy();
      return;
    }
    socket = s;
    const timer = setTimeout(() => {
      deps.log.warn('discord did not answer the handshake');
      s.destroy();
    }, HANDSHAKE_TIMEOUT_MS);
    let pending: Buffer = Buffer.alloc(0);
    s.on('data', (chunk: Buffer) => {
      let got: { frames: Frame[]; rest: Buffer };
      try {
        got = decodeFrames(Buffer.concat([pending, chunk]));
      } catch (e) {
        deps.log.warn('discord sent a bad frame', e);
        s.destroy();
        return;
      }
      pending = got.rest;
      for (const { op, payload } of got.frames) {
        const p = Inbound.safeParse(payload).data ?? {};
        if (op === OP.ping) send(OP.pong, payload);
        else if (op === OP.close) {
          deps.log.warn(`discord closed the connection: ${JSON.stringify(payload).slice(0, 200)}`);
          s.destroy();
        } else if (op === OP.frame && p.cmd === 'DISPATCH' && p.evt === 'READY') {
          clearTimeout(timer);
          ready = true;
          deps.log.info('discord connected');
          flush();
        } else if (op === OP.frame && p.evt === 'ERROR')
          deps.log.warn(
            `discord refused ${String(p.cmd)}: ${JSON.stringify(payload).slice(0, 200)}`,
          );
      }
    });
    s.on('error', () => undefined); // 'close' follows
    s.on('close', () => {
      clearTimeout(timer);
      if (socket === s) {
        socket = null;
        ready = false;
        shown = undefined;
        scheduleRetry();
      }
    });
    send(OP.handshake, { v: 1, client_id: deps.clientId });
  }

  function sync(): void {
    if (stopped) return;
    if (socket) flush();
    else if (want !== null && !connecting && !retry) void start();
  }

  /** Clears the activity and disconnects; `set` connects again. */
  function stop(): void {
    want = null;
    clearTimeout(retry);
    retry = undefined;
    const s = socket;
    if (!s) return;
    flush();
    socket = null;
    ready = false;
    shown = undefined;
    s.end();
  }

  return {
    /** Shows this activity, or clears it (null). */
    set(activity: Activity | null): void {
      want = activity;
      sync();
    },
    stop,
    /** For good, at quit. */
    close(): void {
      stop();
      stopped = true;
    },
  };
}
