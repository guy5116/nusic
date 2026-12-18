import { randomUUID } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fc from 'fast-check';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  activityFor,
  decodeFrames,
  discordPresence,
  encodeFrame,
  ipcPaths,
  OP,
  presenceFor,
  type Frame,
} from './discord';

const waitFor = (fn: () => void): Promise<void> =>
  vi.waitFor(fn, { timeout: 20_000, interval: 50 });
const quiet = { info: () => undefined, warn: () => undefined };

describe('the IPC framing', () => {
  it('is a little-endian opcode and length, then JSON, read across split chunks', () => {
    const a = encodeFrame(OP.handshake, { v: 1, client_id: '42' });
    expect(a.readUInt32LE(0)).toBe(0);
    expect(a.readUInt32LE(4)).toBe(a.length - 8);
    const b = encodeFrame(OP.frame, { cmd: 'DISPATCH', evt: 'READY' });
    const both = Buffer.concat([a, b]);
    expect(decodeFrames(both).frames).toEqual([
      { op: 0, payload: { v: 1, client_id: '42' } },
      { op: 1, payload: { cmd: 'DISPATCH', evt: 'READY' } },
    ]);
    const part = decodeFrames(both.subarray(0, a.length + 5));
    expect(part.frames).toHaveLength(1);
    expect(part.rest).toHaveLength(5);
  });

  it('refuses an oversized frame', () => {
    const head = Buffer.alloc(8);
    head.writeUInt32LE(1, 0);
    head.writeUInt32LE(1 << 20, 4);
    expect(() => decodeFrames(head)).toThrow();
  });
});

describe('ipcPaths', () => {
  it('lists discord-ipc-0 to 9 in the runtime folder, Flatpak and Snap; pipes on Windows', () => {
    const linux = ipcPaths('linux', { XDG_RUNTIME_DIR: '/run/user/1000' });
    expect(linux).toHaveLength(30);
    expect(linux[0]).toBe(join('/run/user/1000', 'discord-ipc-0'));
    expect(linux).toContain(join('/run/user/1000', 'app/com.discordapp.Discord', 'discord-ipc-9'));
    expect(linux).toContain(join('/run/user/1000', 'snap.discord', 'discord-ipc-0'));
    expect(ipcPaths('linux', {})[0]).toBe(join('/tmp', 'discord-ipc-0'));
    expect(ipcPaths('win32', {})).toEqual(
      Array.from({ length: 10 }, (_, i) => `\\\\?\\pipe\\discord-ipc-${String(i)}`),
    );
  });
});

describe('activityFor', () => {
  it('is the title and the artist, clipped to what Discord takes', () => {
    expect(activityFor({ title: 'Song', artist: 'Band', titleIsFileName: false })).toEqual({
      details: 'Song',
      state: 'Band',
    });
    expect(activityFor({ title: 'Song', artist: null, titleIsFileName: false })).toEqual({
      details: 'Song',
    });
    const long = activityFor({ title: '😀'.repeat(100), artist: 'X', titleIsFileName: false });
    expect(long?.details?.length).toBeLessThanOrEqual(128);
    expect(long?.details?.endsWith('…')).toBe(true);
    expect(long?.state).toBe('X\u200b');
    expect(activityFor({ title: '  ', artist: '', titleIsFileName: false })).toBeNull();
  });

  it('leaves out a title that is only the file name', () => {
    expect(activityFor({ title: '03 track', artist: 'Band', titleIsFileName: true })).toEqual({
      state: 'Band',
    });
    expect(activityFor({ title: '03 track', artist: null, titleIsFileName: true })).toBeNull();
  });

  it('never carries a path or file name (property)', () => {
    // Path parts are words starting with Q; tags never hold a Q, so any Q in a payload would be
    // a leak. The title falls back to the file's name like the library's (repo.ts).
    const part = fc.stringMatching(/^Q[a-z0-9 ._-]{1,12}$/);
    const tag = fc.option(fc.string({ maxLength: 200 }).filter((s) => !s.includes('Q')));
    fc.assert(
      fc.property(
        fc.array(part, { minLength: 1, maxLength: 4 }),
        part,
        tag,
        tag,
        (dirs, file, title, artist) => {
          const stem = file.replace(/\.[^.]+$/, '') || file;
          const shown = title?.trim() || stem;
          const payload = JSON.stringify(
            activityFor({ title: shown, artist, titleIsFileName: shown === stem }),
          );
          for (const p of [...dirs, file, stem]) expect(payload).not.toContain(p);
          expect(payload).not.toContain('Q');
        },
      ),
    );
  });
});

/** A Discord app: answers the handshake with READY and records every frame. */
async function fakeDiscord(opts: { answer?: 'ready' | 'close' } = {}): Promise<{
  path: string;
  frames: Frame[];
  raw: Buffer[];
  sockets: Socket[];
  server: Server;
}> {
  const path =
    process.platform === 'win32'
      ? `\\\\.\\pipe\\nusic-discord-test-${randomUUID()}`
      : join(mkdtempSync(join(tmpdir(), 'nusic-discord-')), 'discord-ipc-0');
  const frames: Frame[] = [];
  const raw: Buffer[] = [];
  const sockets: Socket[] = [];
  const server = createServer((socket) => {
    sockets.push(socket);
    let buf: Buffer = Buffer.alloc(0);
    socket.on('error', () => undefined);
    socket.on('data', (chunk: Buffer) => {
      raw.push(chunk);
      const got = decodeFrames(Buffer.concat([buf, chunk]));
      buf = got.rest;
      for (const f of got.frames) {
        frames.push(f);
        if (f.op !== OP.handshake) continue;
        if (opts.answer === 'close')
          socket.write(encodeFrame(OP.close, { code: 4000, message: 'Invalid Client ID' }));
        else
          socket.write(
            encodeFrame(OP.frame, {
              cmd: 'DISPATCH',
              evt: 'READY',
              data: { v: 1, user: { id: '1', username: 'someone' } },
            }),
          );
      }
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path, resolve));
  return { path, frames, raw, sockets, server };
}

const servers: Server[] = [];
const presences: { close(): void }[] = [];
afterEach(() => {
  for (const p of presences.splice(0)) p.close();
  for (const s of servers.splice(0)) s.close();
});

function presence(paths: string[], retryMs = 30_000) {
  const p = discordPresence({ clientId: '1234567890', paths, pid: 4242, retryMs, log: quiet });
  presences.push(p);
  return p;
}

const activities = (frames: Frame[]): unknown[] =>
  frames.filter((f) => f.op === OP.frame).map((f) => (f.payload as { args: unknown }).args);

describe('discordPresence against a fake Discord', () => {
  it('shakes hands, then sends the activity: Listening, title and artist only', async () => {
    const d = await fakeDiscord();
    const p = presence(['/nonexistent/discord-ipc-0', d.path]);
    p.set({ details: 'Song', state: 'Band' });
    await waitFor(() => {
      expect(activities(d.frames)).toHaveLength(1);
    });
    expect(d.frames[0]).toEqual({ op: OP.handshake, payload: { v: 1, client_id: '1234567890' } });
    const frame = d.frames[1]?.payload as Record<string, unknown>;
    expect(Object.keys(frame).sort()).toEqual(['args', 'cmd', 'nonce']);
    expect(frame.cmd).toBe('SET_ACTIVITY');
    expect(frame.args).toEqual({
      pid: 4242,
      activity: { type: 2, details: 'Song', state: 'Band' },
    });
    // The same activity again sends nothing; a pause clears it.
    p.set({ details: 'Song', state: 'Band' });
    p.set(null);
    await waitFor(() => {
      expect(activities(d.frames)).toHaveLength(2);
    });
    expect(activities(d.frames)[1]).toEqual({ pid: 4242 });
  });

  it('records each frame it sends for Network Activity (phase-5 §5.7)', async () => {
    const d = await fakeDiscord();
    const sent: number[] = [];
    const p = discordPresence({
      clientId: '1234567890',
      paths: [d.path],
      pid: 4242,
      log: quiet,
      record: (bytes) => sent.push(bytes),
    });
    presences.push(p);
    p.set({ details: 'Song', state: 'Band' });
    await waitFor(() => {
      expect(activities(d.frames)).toHaveLength(1);
    });
    // The handshake and the activity, each by its size on the wire.
    expect(sent).toHaveLength(2);
    expect(sent.reduce((a, b) => a + b, 0)).toBe(Buffer.concat(d.raw).byteLength);
  });

  it('clears the activity and hangs up when stopped, and connects again when asked', async () => {
    const d = await fakeDiscord();
    const p = presence([d.path]);
    p.set({ details: 'One' });
    await waitFor(() => {
      expect(activities(d.frames)).toHaveLength(1);
    });
    const ended = new Promise<void>((resolve) => d.sockets[0]?.on('end', resolve));
    p.stop();
    await ended;
    expect(activities(d.frames)[1]).toEqual({ pid: 4242 });
    p.set({ details: 'Two' });
    await waitFor(() => {
      expect(d.sockets).toHaveLength(2);
      expect(activities(d.frames)).toHaveLength(3);
    });
  });

  it('does not connect just to clear, and finds Discord once it starts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'nusic-discord-'));
    const path =
      process.platform === 'win32'
        ? `\\\\.\\pipe\\nusic-discord-late-${randomUUID()}`
        : join(dir, 'discord-ipc-0');
    const p = presence([path], 50);
    p.set(null);
    p.set({ details: 'Late' }); // nothing listens yet: tried again every 50 ms
    await new Promise((r) => setTimeout(r, 120));
    const frames: Frame[] = [];
    const server = createServer((socket) => {
      socket.on('data', (chunk: Buffer) => {
        for (const f of decodeFrames(chunk).frames) {
          frames.push(f);
          if (f.op === OP.handshake)
            socket.write(encodeFrame(OP.frame, { cmd: 'DISPATCH', evt: 'READY' }));
        }
      });
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(path, resolve));
    await waitFor(() => {
      expect(activities(frames)).toEqual([{ pid: 4242, activity: { type: 2, details: 'Late' } }]);
    });
  });

  it('answers a ping and survives Discord refusing the app ID', async () => {
    const d = await fakeDiscord({ answer: 'close' });
    const p = presence([d.path], 60_000);
    p.set({ details: 'Song' });
    await waitFor(() => {
      expect(d.frames.filter((f) => f.op === OP.handshake)).toHaveLength(1);
    });
    await new Promise((r) => setTimeout(r, 100));
    expect(activities(d.frames)).toEqual([]);

    const ok = await fakeDiscord();
    const q = presence([ok.path]);
    q.set({ details: 'Song' });
    await waitFor(() => {
      expect(ok.sockets).toHaveLength(1);
    });
    ok.sockets[0]?.write(encodeFrame(OP.ping, { n: 7 }));
    await waitFor(() => {
      expect(ok.frames).toContainEqual({ op: OP.pong, payload: { n: 7 } });
    });
  });

  it('never connects without an application ID', async () => {
    const d = await fakeDiscord();
    expect(presenceFor('', [d.path], quiet)).toBeNull();
    // The same path with an ID does connect, so the check above could fail.
    const p = presenceFor('1234', [d.path], quiet);
    if (p) presences.push(p);
    p?.set({ details: 'Song' });
    await waitFor(() => {
      expect(d.frames[0]).toEqual({ op: OP.handshake, payload: { v: 1, client_id: '1234' } });
    });
  });

  it('sends Discord no path or file name, byte for byte', async () => {
    const d = await fakeDiscord();
    const p = presence([d.path]);
    // A song with no title tag: the library shows its file name, which Discord never gets.
    const rel = 'Private Folder/Secret Name.mp3';
    p.set(activityFor({ title: 'Secret Name', artist: 'Band', titleIsFileName: true }));
    await waitFor(() => {
      expect(activities(d.frames)).toHaveLength(1);
    });
    const bytes = Buffer.concat(d.raw).toString('utf8');
    for (const leak of ['Secret Name', 'Private Folder', rel, '.mp3', '/', tmpdir()])
      expect(bytes).not.toContain(leak);
    expect(activities(d.frames)[0]).toEqual({ pid: 4242, activity: { type: 2, state: 'Band' } });
  });
});
