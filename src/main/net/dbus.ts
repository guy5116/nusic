// Is a StatusNotifierItem host on the session bus? (platform-notes.md §Tray, ADR-311). A Linux
// tray needs one; without it close-to-tray is turned off. One property read over the D-Bus wire
// protocol on the local session-bus socket: no library, no child process, and nothing leaves the
// machine. It lives in src/main/net because it opens a socket.
import { connect } from 'node:net';

const WATCHER = 'org.kde.StatusNotifierWatcher';
const TIMEOUT_MS = 1_000;

/** The session bus socket from `DBUS_SESSION_BUS_ADDRESS`, or `$XDG_RUNTIME_DIR/bus`. */
export function sessionBusPath(env: NodeJS.ProcessEnv): string | null {
  const address = env.DBUS_SESSION_BUS_ADDRESS;
  if (!address) return env.XDG_RUNTIME_DIR ? `${env.XDG_RUNTIME_DIR}/bus` : null;
  // Several addresses may be listed; the first unix one wins. tcp: and others aren't supported.
  for (const entry of address.split(';')) {
    if (!entry.startsWith('unix:')) continue;
    const params = new Map(
      entry
        .slice(5)
        .split(',')
        .map((kv) => {
          const i = kv.indexOf('=');
          return [kv.slice(0, i), decodeURIComponent(kv.slice(i + 1))] as const;
        }),
    );
    const path = params.get('path');
    if (path) return path;
    const abstract = params.get('abstract');
    if (abstract) return `\0${abstract}`;
  }
  return null;
}

/** Marshals D-Bus values, little-endian, with the alignment the wire format wants. */
class Writer {
  readonly bytes: number[] = [];
  align(n: number): this {
    while (this.bytes.length % n) this.bytes.push(0);
    return this;
  }
  byte(b: number): this {
    this.bytes.push(b);
    return this;
  }
  u32(v: number): this {
    this.align(4);
    this.bytes.push(v & 0xff, (v >>> 8) & 0xff, (v >>> 16) & 0xff, (v >>> 24) & 0xff);
    return this;
  }
  string(s: string): this {
    const b = Buffer.from(s, 'utf8');
    this.u32(b.length);
    this.bytes.push(...b, 0);
    return this;
  }
  signature(s: string): this {
    this.bytes.push(s.length, ...Buffer.from(s, 'ascii'), 0);
    return this;
  }
  /** An array: its byte length (padding after it not counted), then the elements `fill` writes. */
  array(elementAlign: number, fill: (w: this) => void): this {
    this.u32(0);
    const at = this.bytes.length - 4;
    this.align(elementAlign);
    const start = this.bytes.length;
    fill(this);
    const n = this.bytes.length - start;
    this.bytes.splice(at, 4, n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff);
    return this;
  }
}

export interface Call {
  serial: number;
  destination: string;
  path: string;
  iface: string;
  member: string;
  /** String arguments, or a body marshalled with its signature. */
  args?: string[];
  body?: { signature: string; bytes: number[] };
  /** Let the bus start the service (a notification daemon activated on demand). */
  autoStart?: boolean;
}

/** A METHOD_CALL; it auto-starts no service (flag 0x2) unless asked to. */
export function encodeCall(c: Call): Buffer {
  const body = new Writer();
  for (const a of c.args ?? []) body.string(a);
  if (c.body) body.bytes.push(...c.body.bytes);
  const fields: [number, string, string][] = [
    [1, 'o', c.path],
    [2, 's', c.iface],
    [3, 's', c.member],
    [6, 's', c.destination],
  ];
  const signature = c.body?.signature ?? 's'.repeat(c.args?.length ?? 0);
  if (signature) fields.push([8, 'g', signature]);
  const w = new Writer()
    .byte(0x6c)
    .byte(1)
    .byte(c.autoStart ? 0 : 0x2)
    .byte(1)
    .u32(body.bytes.length)
    .u32(c.serial);
  const fieldBytes = new Writer();
  for (const [code, sig, value] of fields) {
    fieldBytes.align(8).byte(code).signature(sig);
    if (sig === 'g') fieldBytes.signature(value);
    else fieldBytes.string(value);
  }
  // The array starts at offset 16, already 8-aligned, so its offsets match the message's.
  w.u32(fieldBytes.bytes.length);
  w.bytes.push(...fieldBytes.bytes);
  w.align(8);
  return Buffer.from([...w.bytes, ...body.bytes]);
}

export interface Message {
  /** Little-endian; the bus answers in its own byte order. */
  le: boolean;
  type: number;
  replySerial: number | null;
  signature: string;
  body: Buffer;
}

/** The first whole message in `buf` and its length, or null until it has all arrived. */
export function decodeMessage(buf: Buffer): { message: Message; length: number } | null {
  if (buf.length < 16) return null;
  const le = buf[0] === 0x6c;
  if (!le && buf[0] !== 0x42) throw new Error('not a D-Bus message');
  const u32 = (at: number): number => (le ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  const bodyLength = u32(4);
  const fieldsLength = u32(12);
  const bodyStart = 16 + fieldsLength + ((8 - ((16 + fieldsLength) % 8)) % 8);
  const length = bodyStart + bodyLength;
  if (buf.length < length) return null;
  let replySerial: number | null = null;
  let signature = '';
  let p = 16;
  const align = (n: number): void => {
    p += (n - (p % n)) % n;
  };
  while (p < 16 + fieldsLength) {
    align(8);
    const code = buf[p] ?? 0;
    const sigLength = buf[p + 1] ?? 0;
    const sig = buf.toString('ascii', p + 2, p + 2 + sigLength);
    p += 3 + sigLength;
    if (sig === 'u') {
      align(4);
      if (code === 5) replySerial = u32(p);
      p += 4;
    } else if (sig === 's' || sig === 'o') {
      align(4);
      p += 4 + u32(p) + 1;
    } else if (sig === 'g') {
      const n = buf[p] ?? 0;
      if (code === 8) signature = buf.toString('ascii', p + 1, p + 1 + n);
      p += n + 2;
    } else if (sig === 'y') {
      p += 1;
    } else {
      throw new Error(`unexpected header field type ${sig}`);
    }
  }
  return {
    message: {
      le,
      type: buf[1] ?? 0,
      replySerial,
      signature,
      body: buf.subarray(bodyStart, length),
    },
    length,
  };
}

/** A `Properties.Get` reply holding a boolean: `v` → `b`. */
export function variantBool(m: Message): boolean | null {
  if (m.signature !== 'v') return null;
  const n = m.body[0] ?? 0;
  if (m.body.toString('ascii', 1, 1 + n) !== 'b') return null;
  const at = 1 + n + 1;
  const aligned = at + ((4 - (at % 4)) % 4);
  if (m.body.length < aligned + 4) return null;
  return (m.le ? m.body.readUInt32LE(aligned) : m.body.readUInt32BE(aligned)) !== 0;
}

/**
 * One method call on the session bus: authenticates as `uid`, says Hello, sends `call` and
 * resolves with its reply (a return or an error), or null on any failure or after `timeoutMs`.
 */
export function busCall(
  socketPath: string | null,
  uid: number,
  call: Omit<Call, 'serial'>,
  timeoutMs = TIMEOUT_MS,
): Promise<Message | null> {
  if (!socketPath) return Promise.resolve(null);
  return new Promise((resolve) => {
    const socket = connect(socketPath);
    let done = false;
    const finish = (m: Message | null): void => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(m);
    };
    const timer = setTimeout(() => {
      finish(null);
    }, timeoutMs);
    let authed = false;
    let pending: Buffer = Buffer.alloc(0);
    socket.on('error', () => {
      finish(null);
    });
    socket.on('close', () => {
      finish(null);
    });
    socket.on('connect', () => {
      const hex = Buffer.from(String(uid), 'ascii').toString('hex');
      socket.write(`\0AUTH EXTERNAL ${hex}\r\n`);
    });
    socket.on('data', (chunk: Buffer) => {
      pending = Buffer.concat([pending, chunk]);
      if (!authed) {
        const end = pending.indexOf('\r\n');
        if (end < 0) return;
        const line = pending.toString('ascii', 0, end);
        pending = pending.subarray(end + 2);
        if (!line.startsWith('OK ')) {
          finish(null);
          return;
        }
        authed = true;
        socket.write(
          Buffer.concat([
            Buffer.from('BEGIN\r\n', 'ascii'),
            encodeCall({
              serial: 1,
              destination: 'org.freedesktop.DBus',
              path: '/org/freedesktop/DBus',
              iface: 'org.freedesktop.DBus',
              member: 'Hello',
            }),
            encodeCall({ ...call, serial: 2 }),
          ]),
        );
      }
      try {
        for (let got = decodeMessage(pending); got; got = decodeMessage(pending)) {
          pending = pending.subarray(got.length);
          // 2: a method return; 3: an error, such as no such service on the bus.
          if (got.message.replySerial === 2) {
            finish(got.message);
            return;
          }
        }
      } catch {
        finish(null);
      }
    });
  });
}

/**
 * Asks the StatusNotifierWatcher whether a host (a panel's tray) is registered. Any failure (no
 * bus, no watcher, a timeout) reads as no host: the safe answer, since it only keeps the window
 * from hiding where nothing could bring it back.
 */
export async function statusNotifierHost(
  socketPath: string | null,
  uid: number,
  timeoutMs = TIMEOUT_MS,
): Promise<boolean> {
  const m = await busCall(
    socketPath,
    uid,
    {
      destination: WATCHER,
      path: '/StatusNotifierWatcher',
      iface: 'org.freedesktop.DBus.Properties',
      member: 'Get',
      args: [WATCHER, 'IsStatusNotifierHostRegistered'],
    },
    timeoutMs,
  );
  return m?.type === 2 && variantBool(m) === true;
}

export interface DesktopNotice {
  appName: string;
  /** The notification this one replaces (the last one's ID), or 0. */
  replacesId: number;
  summary: string;
  body: string;
  /** A file:// URI of an image the notification server reads itself, or null. */
  image: string | null;
  /** The .desktop file's name without `.desktop`, so the server can group and style it. */
  desktopEntry: string;
}

/**
 * The body of org.freedesktop.Notifications.Notify (`susssasa{sv}i`): no actions, normal
 * urgency (GNOME and KDE show no popup for low; do-not-disturb holds back all but critical), the
 * server's default timeout. The image is a path hint, so the notification server, not
 * Nusic, decodes it (ADR-363).
 */
export function notifyBody(n: DesktopNotice): { signature: string; bytes: number[] } {
  const w = new Writer()
    .string(n.appName)
    .u32(n.replacesId)
    .string('')
    .string(n.summary)
    .string(n.body)
    .array(4, () => undefined);
  const hints: [string, (x: Writer) => void][] = [
    ['urgency', (x) => x.signature('y').byte(1)],
    ['desktop-entry', (x) => x.signature('s').string(n.desktopEntry)],
  ];
  if (n.image) {
    const image = n.image;
    hints.push(['image-path', (x) => x.signature('s').string(image)]);
  }
  w.array(8, (x) => {
    for (const [key, value] of hints) value(x.align(8).string(key));
  });
  w.u32(-1 >>> 0); // the server's default timeout
  return { signature: 'susssasa{sv}i', bytes: w.bytes };
}

/** Shows a notification through the desktop's notification server; resolves with its ID, or null. */
export async function desktopNotify(
  socketPath: string | null,
  uid: number,
  n: DesktopNotice,
): Promise<number | null> {
  const m = await busCall(socketPath, uid, {
    destination: 'org.freedesktop.Notifications',
    path: '/org/freedesktop/Notifications',
    iface: 'org.freedesktop.Notifications',
    member: 'Notify',
    body: notifyBody(n),
    autoStart: true,
  });
  if (m?.type !== 2 || m.signature !== 'u' || m.body.length < 4) return null;
  return m.le ? m.body.readUInt32LE(0) : m.body.readUInt32BE(0);
}
