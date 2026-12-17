import { mkdtempSync } from 'node:fs';
import { createServer, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  decodeMessage,
  desktopNotify,
  encodeCall,
  notifyBody,
  sessionBusPath,
  statusNotifierHost,
} from './dbus';

describe('sessionBusPath', () => {
  it('reads unix path and abstract addresses, and falls back to the runtime dir', () => {
    expect(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus' })).toBe(
      '/run/user/1000/bus',
    );
    expect(
      sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'tcp:host=x;unix:abstract=/tmp/dbus-ab,guid=1' }),
    ).toBe('\0/tmp/dbus-ab');
    expect(sessionBusPath({ XDG_RUNTIME_DIR: '/run/user/7' })).toBe('/run/user/7/bus');
    expect(sessionBusPath({ DBUS_SESSION_BUS_ADDRESS: 'tcp:host=localhost,port=1' })).toBeNull();
    expect(sessionBusPath({})).toBeNull();
  });
});

describe('the wire format', () => {
  it('decodes what it encodes, header fields included', () => {
    const call = encodeCall({
      serial: 7,
      destination: 'org.kde.StatusNotifierWatcher',
      path: '/StatusNotifierWatcher',
      iface: 'org.freedesktop.DBus.Properties',
      member: 'Get',
      args: ['org.kde.StatusNotifierWatcher', 'IsStatusNotifierHostRegistered'],
    });
    const got = decodeMessage(Buffer.concat([call, Buffer.from([1, 2])]));
    expect(got?.length).toBe(call.length);
    expect(got?.message).toMatchObject({ le: true, type: 1, replySerial: null, signature: 'ss' });
    // A partial message waits for the rest.
    expect(decodeMessage(call.subarray(0, call.length - 1))).toBeNull();
  });
});

/** A method return or error replying to `serial`, as a bus would send it. */
function reply(serial: number, kind: 'true' | 'false' | 'error'): Buffer {
  const fields =
    kind === 'error'
      ? // REPLY_SERIAL (5, u), then SIGNATURE (8, g) 's'
        [5, 1, 0x75, 0, serial, 0, 0, 0, 8, 1, 0x67, 0, 1, 0x73, 0, 0]
      : [5, 1, 0x75, 0, serial, 0, 0, 0, 8, 1, 0x67, 0, 1, 0x76, 0, 0];
  const body =
    kind === 'error'
      ? [4, 0, 0, 0, ...Buffer.from('nope'), 0]
      : [1, 0x62, 0, 0, kind === 'true' ? 1 : 0, 0, 0, 0];
  const head = Buffer.alloc(16);
  head.write('l', 0);
  head[1] = kind === 'error' ? 3 : 2;
  head[3] = 1;
  head.writeUInt32LE(body.length, 4);
  head.writeUInt32LE(99, 8);
  head.writeUInt32LE(fields.length - 2, 12); // the last two bytes pad to 8
  return Buffer.concat([head, Buffer.from(fields), Buffer.from(body)]);
}

/** Just enough of a bus: auth, then one answer to the second call. */
function fakeBus(
  answer: 'true' | 'false' | 'error' | 'reject' | 'silent' | 'garbage',
): Promise<string> {
  const path = join(mkdtempSync(join(tmpdir(), 'nusic-dbus-')), 'bus');
  server = createServer((socket) => {
    let buf = Buffer.alloc(0);
    let begun = false;
    socket.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      if (!begun) {
        const line = buf.indexOf('\r\n');
        if (line < 0) return;
        seen.push(buf.toString('ascii', 0, line));
        buf = buf.subarray(line + 2);
        if (answer === 'reject') {
          socket.write('REJECTED EXTERNAL\r\n');
          return;
        }
        socket.write('OK 0123456789abcdef\r\n');
        begun = true;
      }
      if (!buf.toString('ascii').startsWith('BEGIN\r\n')) return;
      const first = decodeMessage(buf.subarray(7));
      const second = first && decodeMessage(buf.subarray(7 + first.length));
      if (!second || answer === 'silent') return;
      seen.push(second.message.signature);
      if (answer === 'garbage') socket.write(Buffer.alloc(32, 0x78));
      else
        socket.write(
          Buffer.concat([reply(1, 'true'), reply(2, answer as 'true' | 'false' | 'error')]),
        );
    });
  });
  const s = server;
  return new Promise((resolve) =>
    s.listen(path, () => {
      resolve(path);
    }),
  );
}

let server: Server | undefined;
/** What the fake bus received: the auth line, then the property call's signature. */
let seen: string[] = [];
afterEach(() => {
  server?.close();
  server = undefined;
  seen = [];
});

describe.skipIf(process.platform === 'win32')('statusNotifierHost', () => {
  it('is true only when the watcher says a host is registered', async () => {
    expect(await statusNotifierHost(await fakeBus('true'), 1000)).toBe(true);
    expect(seen).toEqual([`\0AUTH EXTERNAL ${Buffer.from('1000').toString('hex')}`, 'ss']);
    server?.close();
    expect(await statusNotifierHost(await fakeBus('false'), 1000)).toBe(false);
  });

  it('reads no watcher, a refused login, silence or no bus as no host', async () => {
    expect(await statusNotifierHost(await fakeBus('error'), 1000)).toBe(false);
    server?.close();
    expect(await statusNotifierHost(await fakeBus('reject'), 1000)).toBe(false);
    server?.close();
    expect(await statusNotifierHost(await fakeBus('silent'), 1000, 200)).toBe(false);
    server?.close();
    expect(await statusNotifierHost(await fakeBus('garbage'), 1000)).toBe(false);
    expect(await statusNotifierHost('/nonexistent/nusic/bus', 1000)).toBe(false);
    expect(await statusNotifierHost(null, 1000)).toBe(false);
  });
});

/** Reads a Notify body (`susssasa{sv}i`) the way a notification server would. */
function readNotify(b: Buffer): Record<string, unknown> {
  let p = 0;
  const align = (n: number): void => {
    p += (n - (p % n)) % n;
  };
  const u32 = (): number => {
    align(4);
    const v = b.readUInt32LE(p);
    p += 4;
    return v;
  };
  const str = (): string => {
    const n = u32();
    const s = b.toString('utf8', p, p + n);
    p += n + 1;
    return s;
  };
  const sig = (): string => {
    const n = b[p] ?? 0;
    const s = b.toString('ascii', p + 1, p + 1 + n);
    p += n + 2;
    return s;
  };
  const out: Record<string, unknown> = {
    app: str(),
    replaces: u32(),
    icon: str(),
    summary: str(),
    body: str(),
    actions: u32(),
  };
  const hintsLength = u32();
  align(8);
  const end = p + hintsLength;
  const hints: Record<string, unknown> = {};
  while (p < end) {
    align(8);
    const key = str();
    hints[key] = sig() === 'y' ? b[p++] : str();
  }
  align(4);
  return { ...out, hints, timeout: b.readInt32LE(p), left: b.length - p - 4 };
}

const notice = {
  appName: 'App',
  replacesId: 0,
  summary: 'S',
  body: '',
  image: null,
  desktopEntry: 'app',
};

describe.skipIf(process.platform === 'win32')('desktopNotify', () => {
  it('sends Notify with a path hint for the image, and returns the server’s ID', async () => {
    const path = join(mkdtempSync(join(tmpdir(), 'nusic-dbus-')), 'bus');
    let notify: { signature: string; body: Buffer; flags: number } | undefined;
    server = createServer((socket) => {
      let buf = Buffer.alloc(0);
      socket.on('data', (chunk: Buffer) => {
        buf = Buffer.concat([buf, chunk]);
        const line = buf.indexOf('\r\n');
        if (line >= 0 && buf.toString('ascii', 0, 5) === '\0AUTH') {
          buf = buf.subarray(line + 2);
          socket.write('OK 0123456789abcdef\r\n');
        }
        if (!buf.toString('ascii').startsWith('BEGIN\r\n')) return;
        const first = decodeMessage(buf.subarray(7));
        const at = 7 + (first?.length ?? 0);
        const second = first && decodeMessage(buf.subarray(at));
        if (!second || notify) return;
        notify = { ...second.message, flags: buf[at + 2] ?? 0 };
        // A method return to serial 2 carrying the notification's ID, 42.
        const head = Buffer.alloc(16);
        head.write('l', 0);
        head[1] = 2;
        head[3] = 1;
        head.writeUInt32LE(4, 4);
        head.writeUInt32LE(99, 8);
        head.writeUInt32LE(14, 12);
        const fields = [5, 1, 0x75, 0, 2, 0, 0, 0, 8, 1, 0x67, 0, 1, 0x75, 0, 0];
        socket.write(Buffer.concat([head, Buffer.from(fields), Buffer.from([42, 0, 0, 0])]));
      });
    });
    const s = server;
    await new Promise<void>((resolve) => s.listen(path, resolve));
    const id = await desktopNotify(path, 1000, {
      ...notice,
      replacesId: 7,
      summary: 'Song <b>&',
      body: 'Band — Record',
      image: 'file:///home/u/.config/App/cache/notify/abc.jpg',
    });
    expect(id).toBe(42);
    expect(notify?.signature).toBe('susssasa{sv}i');
    expect(notify?.flags).toBe(0); // the bus may start the server
    expect(readNotify(notify?.body ?? Buffer.alloc(0))).toEqual({
      app: 'App',
      replaces: 7,
      icon: '',
      summary: 'Song <b>&',
      body: 'Band — Record',
      actions: 0,
      hints: {
        urgency: 0,
        'desktop-entry': 'app',
        'image-path': 'file:///home/u/.config/App/cache/notify/abc.jpg',
      },
      timeout: -1,
      left: 0,
    });
    expect(readNotify(Buffer.from(notifyBody(notice).bytes)).hints).toEqual({
      urgency: 0,
      'desktop-entry': 'app',
    });
  });

  it('gives null without a server', async () => {
    expect(await desktopNotify('/nonexistent/nusic/bus', 1000, notice)).toBeNull();
    expect(await desktopNotify(null, 1000, notice)).toBeNull();
  });
});
