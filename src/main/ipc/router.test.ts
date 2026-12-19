import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ ipcMain: { handle: vi.fn() }, app: { isPackaged: false } }));

const { checkSender, parseInput } = await import('./router');
const { requests } = await import('../../shared/ipc/contract');
const allowed = new Set(['nusic-app://nusic']);

describe('checkSender', () => {
  it('accepts the main frame of a known window on an allowed origin', () => {
    expect(
      checkSender(
        { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' },
        'settings.set',
        allowed,
      ),
    ).toEqual({ ok: true, value: 'ui' });
  });

  it.each([
    ['a subframe', { isMainFrame: false, origin: 'nusic-app://nusic', kind: 'ui' as const }],
    [
      'a foreign origin',
      { isMainFrame: true, origin: 'https://evil.example', kind: 'ui' as const },
    ],
    [
      'the dev origin when not allowed',
      { isMainFrame: true, origin: 'http://localhost:5173', kind: 'ui' as const },
    ],
    ['an unknown window', { isMainFrame: true, origin: 'nusic-app://nusic', kind: undefined }],
    [
      'a window outside the channel allowlist',
      { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'engine' as const },
    ],
  ])('rejects %s', (_label, sender) => {
    expect(checkSender(sender, 'settings.set', allowed)).toMatchObject({
      ok: false,
      error: { code: 'IPC_FORBIDDEN' },
    });
  });
});

describe('parseInput', () => {
  it('rejects malformed payloads', () => {
    expect(parseInput('settings.set', { id: 42 })).toMatchObject({
      ok: false,
      error: { code: 'IPC_INVALID' },
    });
    expect(
      parseInput('commands.dispatch', { id: 'x', args: {}, origin: 'deeplink' }),
    ).toMatchObject({ ok: false });
    expect(parseInput('settings.set', 'nope')).toMatchObject({ ok: false });
    expect(parseInput('settings.set', { id: 'window.titlebar', value: 'native' }).ok).toBe(true);
  });
});

describe('portability.state (5.4)', () => {
  it('answers the UI only, and takes nothing from it', () => {
    const ui = { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' as const };
    expect(checkSender(ui, 'portability.state', allowed).ok).toBe(true);
    for (const kind of ['engine', 'mini', 'tasks'] as const)
      expect(checkSender({ ...ui, kind }, 'portability.state', allowed).ok).toBe(false);
    expect(parseInput('portability.state', {}).ok).toBe(true);
    expect(parseInput('portability.state', 'x').ok).toBe(false);
    expect(parseInput('portability.state', { path: '/etc' })).toEqual({ ok: true, value: {} });
  });
});

describe('remote.status (5.5)', () => {
  it('answers the UI only, and takes nothing from it', () => {
    const ui = { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' as const };
    expect(checkSender(ui, 'remote.status', allowed).ok).toBe(true);
    for (const kind of ['engine', 'mini', 'tasks'] as const)
      expect(checkSender({ ...ui, kind }, 'remote.status', allowed).ok).toBe(false);
    expect(checkSender({ ...ui, isMainFrame: false }, 'remote.status', allowed).ok).toBe(false);
    expect(
      checkSender({ ...ui, origin: 'http://127.0.0.1:47620' }, 'remote.status', allowed).ok,
    ).toBe(false);
    expect(parseInput('remote.status', {}).ok).toBe(true);
    expect(parseInput('remote.status', 'x').ok).toBe(false);
  });
});

describe('the tasks window', () => {
  const tasks = { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'tasks' as const };
  it('may only report cover results, and nothing else may', () => {
    expect(checkSender(tasks, 'covers.done', allowed).ok).toBe(true);
    expect(checkSender(tasks, 'settings.getAll', allowed).ok).toBe(false);
    expect(checkSender({ ...tasks, kind: 'ui' }, 'covers.done', allowed).ok).toBe(false);
  });

  it('has its results validated before main sees them', () => {
    const hash = 'a'.repeat(64);
    const done = (v: unknown): boolean => parseInput('covers.done', v).ok;
    expect(done({ hash, ok: false, reason: 'undecodable' })).toBe(true);
    expect(done({ hash, ok: true, width: 1, height: 1, thumbs: [] })).toBe(false);
    expect(done({ hash: '../x', ok: false, reason: 'crashed' })).toBe(false);
  });

  it("reports a download's square art only from the tasks window, validated", () => {
    expect(checkSender(tasks, 'art.done', allowed).ok).toBe(true);
    expect(checkSender({ ...tasks, kind: 'ui' }, 'art.done', allowed).ok).toBe(false);
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);
    const done = (v: unknown): boolean => parseInput('art.done', v).ok;
    expect(done({ id, ok: true, side: 600, bytes: jpeg })).toBe(true);
    expect(done({ id, ok: false, reason: 'timeout' })).toBe(true);
    expect(done({ id, ok: true, side: 499, bytes: jpeg })).toBe(false);
    expect(done({ id, ok: true, side: 1401, bytes: jpeg })).toBe(false);
    expect(done({ id, ok: true, side: 600, bytes: new Uint8Array([0x89, 0x50, 0x4e]) })).toBe(
      false,
    );
    expect(done({ id, ok: true, side: 600, bytes: 'not bytes' })).toBe(false);
    expect(done({ id: '../../x', ok: false, reason: 'timeout' })).toBe(false);
  });

  it("reports a cover's palette only from the tasks window, every number bounded", () => {
    expect(checkSender(tasks, 'swatches.done', allowed).ok).toBe(true);
    expect(checkSender({ ...tasks, kind: 'ui' }, 'swatches.done', allowed).ok).toBe(false);
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const s = { l: 0.5, c: 0.1, h: 200, weight: 0.5 };
    const done = (v: unknown): boolean => parseInput('swatches.done', v).ok;
    expect(done({ id, ok: true, swatches: [s, s] })).toBe(true);
    expect(done({ id, ok: false, reason: 'undecodable' })).toBe(true);
    expect(done({ id, ok: true, swatches: Array.from({ length: 9 }, () => s) })).toBe(false);
    expect(done({ id, ok: true, swatches: [{ ...s, l: 2 }] })).toBe(false);
    expect(done({ id, ok: true, swatches: [{ ...s, h: Number.NaN }] })).toBe(false);
    expect(done({ id, ok: true, swatches: [{ ...s, extra: 'x' }] })).toBe(false);
  });

  it("reports Rewind's cards only from the tasks window, each one a PNG (ADR-515)", () => {
    expect(checkSender(tasks, 'rewind.done', allowed).ok).toBe(true);
    expect(checkSender({ ...tasks, kind: 'ui' }, 'rewind.done', allowed).ok).toBe(false);
    expect(checkSender({ ...tasks, kind: 'ui' }, 'rewind.get', allowed).ok).toBe(true);
    expect(checkSender(tasks, 'rewind.get', allowed).ok).toBe(false);
    const id = '0f8fad5b-d9cb-469f-a165-70867728950e';
    const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]);
    const done = (v: unknown): boolean => parseInput('rewind.done', v).ok;
    expect(done({ id, ok: true, cards: [png, png, png, png] })).toBe(true);
    expect(done({ id, ok: false })).toBe(true);
    expect(done({ id, ok: true, cards: [png, png, png] })).toBe(false);
    expect(done({ id, ok: true, cards: [png, png, png, new Uint8Array([0xff, 0xd8, 0xff])] })).toBe(
      false,
    );
    expect(done({ id, ok: true, cards: [png, png, png, 'x'] })).toBe(false);
    expect(done({ id: '../x', ok: false })).toBe(false);
    expect(parseInput('rewind.get', { year: 1969 }).ok).toBe(false);
    expect(parseInput('rewind.get', {}).ok).toBe(true);
  });
});

describe('dynamic color (phase-6 §6.3)', () => {
  const from = (kind: 'ui' | 'mini' | 'engine' | 'tasks') => ({
    isMainFrame: true,
    origin: 'nusic-app://nusic',
    kind,
  });
  it('lets the UI and mini player ask for a cover palette and the desktop palette', () => {
    for (const channel of ['covers.palette', 'desktopPalette.get'] as const) {
      expect(checkSender(from('ui'), channel, allowed).ok).toBe(true);
      expect(checkSender(from('mini'), channel, allowed).ok).toBe(true);
      expect(checkSender(from('engine'), channel, allowed).ok).toBe(false);
      expect(checkSender(from('tasks'), channel, allowed).ok).toBe(false);
    }
    expect(parseInput('covers.palette', { hash: 'a'.repeat(64) }).ok).toBe(true);
    expect(parseInput('covers.palette', { hash: '../covers/x' }).ok).toBe(false);
  });
});

describe('Spotify import (phase-3 §3.4)', () => {
  const from = (kind: 'ui' | 'mini' | 'engine' | 'tasks') => ({
    isMainFrame: true,
    origin: 'nusic-app://nusic',
    kind,
  });
  it('answers the UI window only', () => {
    // ListenBrainz's playlist listing (3.5, ADR-196) too.
    for (const channel of [
      'spotify.status',
      'spotify.signIn',
      'spotify.playlists',
      'listenbrainz.playlists',
    ] as const) {
      expect(checkSender(from('ui'), channel, allowed).ok).toBe(true);
      for (const other of ['mini', 'engine', 'tasks'] as const)
        expect(checkSender(from(other), channel, allowed).ok).toBe(false);
    }
  });
  it('takes a bounded Client ID and nothing else', () => {
    const signIn = (v: unknown): boolean => parseInput('spotify.signIn', v).ok;
    expect(signIn({ clientId: '0123456789abcdef0123456789abcdef' })).toBe(true);
    expect(signIn({ liked: true })).toBe(true);
    expect(signIn({ clientId: 'x'.repeat(101) })).toBe(false);
    expect(signIn({ clientId: 42 })).toBe(false);
    expect(signIn({ clientId: '   ' })).toBe(false);
  });
});

describe('profiles (phase-6 §6.6)', () => {
  const from = (kind: 'ui' | 'mini' | 'engine' | 'tasks') => ({
    isMainFrame: true,
    origin: 'nusic-app://nusic',
    kind,
  });
  it('lets only the UI ask for the profiles', () => {
    expect(checkSender(from('ui'), 'profiles.get', allowed).ok).toBe(true);
    for (const kind of ['mini', 'engine', 'tasks'] as const)
      expect(checkSender(from(kind), 'profiles.get', allowed).ok).toBe(false);
    expect(parseInput('profiles.get', {}).ok).toBe(true);
  });
});

describe('history import (phase-3 §3.7)', () => {
  const from = (kind: 'ui' | 'mini' | 'engine' | 'tasks') => ({
    isMainFrame: true,
    origin: 'nusic-app://nusic',
    kind,
  });
  it('lists imports to the UI window only', () => {
    expect(checkSender(from('ui'), 'history.list', allowed).ok).toBe(true);
    for (const other of ['mini', 'engine', 'tasks'] as const)
      expect(checkSender(from(other), 'history.list', allowed).ok).toBe(false);
    expect(parseInput('history.list', {}).ok).toBe(true);
    expect(parseInput('history.list', 'x').ok).toBe(false);
  });
});

describe('waveform.get (7.3)', () => {
  it('answers the UI only, for a track ID and nothing else', () => {
    const ui = { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' as const };
    expect(checkSender(ui, 'waveform.get', allowed).ok).toBe(true);
    for (const kind of ['engine', 'mini', 'tasks'] as const)
      expect(checkSender({ ...ui, kind }, 'waveform.get', allowed).ok).toBe(false);
    expect(parseInput('waveform.get', { trackId: 1 }).ok).toBe(true);
    for (const trackId of [0, -1, 1.5, '1', null])
      expect(parseInput('waveform.get', { trackId }).ok).toBe(false);
    expect(parseInput('waveform.get', { trackId: 1, path: '/etc' })).toEqual({
      ok: true,
      value: { trackId: 1 },
    });
  });
});

describe('drop.files, privacy.get and updates.get (5.3, 5.7)', () => {
  const ui = { isMainFrame: true, origin: 'nusic-app://nusic', kind: 'ui' as const };
  it.each(['drop.files', 'privacy.get', 'updates.get'] as const)(
    '%s answers the UI main frame on an allowed origin only',
    (channel) => {
      expect(checkSender(ui, channel, allowed).ok).toBe(true);
      for (const kind of ['engine', 'mini', 'tasks', undefined] as const)
        expect(checkSender({ ...ui, kind }, channel, allowed).ok).toBe(false);
      expect(checkSender({ ...ui, isMainFrame: false }, channel, allowed).ok).toBe(false);
      expect(checkSender({ ...ui, origin: 'https://evil.example' }, channel, allowed).ok).toBe(
        false,
      );
    },
  );

  it('privacy.get and updates.get take nothing from the page', () => {
    for (const channel of ['privacy.get', 'updates.get'] as const) {
      expect(parseInput(channel, {}).ok).toBe(true);
      expect(parseInput(channel, 'x').ok).toBe(false);
      expect(parseInput(channel, { path: '/etc' })).toEqual({ ok: true, value: {} });
    }
  });

  it('drop.files takes 1 to 100 bounded paths and nothing else', () => {
    expect(parseInput('drop.files', { paths: ['/music/a.flac'] })).toEqual({
      ok: true,
      value: { paths: ['/music/a.flac'] },
    });
    expect(parseInput('drop.files', { paths: ['/a'], url: 'https://x' })).toEqual({
      ok: true,
      value: { paths: ['/a'] },
    });
    for (const input of [
      {},
      { paths: [] },
      { paths: '/etc/passwd' },
      { paths: [42] },
      { paths: ['x'.repeat(4097)] },
      { paths: Array.from({ length: 101 }, (_, i) => `/m/${String(i)}.mp3`) },
      'x',
      null,
    ])
      expect(parseInput('drop.files', input)).toMatchObject({
        ok: false,
        error: { code: 'IPC_INVALID' },
      });
  });
});

/**
 * The converse of "every action is a command" (CLAUDE.md, ADR-547): a request the UI may make
 * either only reads (it may fill a derived cache, such as a waveform or a cover's palette), or
 * changes state for a reason given here. A new request fails until it is put in one list.
 */
describe('requests open to the UI window', () => {
  const READS = [
    'app.info',
    'settings.getAll',
    'profiles.get',
    'diagnostics.get',
    'privacy.get',
    'updates.get',
    'themes.list',
    'covers.palette',
    'desktopPalette.get',
    'customCss.get',
    'about.licenses',
    'player.snapshot',
    'output.get',
    'library.trackSummaries',
    'library.roots',
    'portability.state',
    'remote.status',
    'library.issues',
    'library.list',
    'library.rows',
    'library.find',
    'library.albums',
    'library.album',
    'library.artists',
    'library.artist',
    'library.genres',
    'library.folders',
    'library.search',
    'playlists.list',
    'tags.load',
    'doctor.summary',
    'doctor.findings',
    'doctor.spectrum',
    'lyrics.get',
    'waveform.get',
    'stats.get',
    'rewind.get',
    'history.list',
    'scrobble.status',
    'spotify.status',
    // These three ask a service, as the page's own view of it; they change nothing here.
    'spotify.playlists',
    'listenbrainz.playlists',
    'tags.lookup',
    'playlists.get',
    'playlists.link',
    'tracks.provenance',
    'playlists.preview',
    'player.upNext',
    'tools.status',
    'downloads.list',
    'downloads.log',
    'imports.list',
    'review.list',
    'review.item',
    'review.thumbs',
  ];
  const WRITES: Record<string, string> = {
    'commands.dispatch': 'how every command runs; the dispatcher checks each one',
    'settings.set':
      'every option is a defineSetting; the store checks each value, and hidden ones refuse',
    'settings.reset': 'as settings.set, back to the default',
    'drop.files': 'only the preload can turn dropped files into paths; main asks natively first',
    'scrobble.signIn':
      'carries a token for the secret store; a command’s arguments can be saved in a key binding',
    'spotify.signIn': 'carries a Client ID for the secret store, as scrobble.signIn',
  };

  it('each only reads, or changes state for a stated reason', () => {
    const open = Object.entries(requests)
      .filter(([, r]) => (r.windows as readonly string[]).includes('ui'))
      .map(([id]) => id);
    expect(open.filter((id) => !READS.includes(id) && !(id in WRITES))).toEqual([]);
    // Nothing listed that the UI can't call, or listed twice.
    expect([...READS, ...Object.keys(WRITES)].filter((id) => !open.includes(id))).toEqual([]);
    expect(READS.filter((id) => id in WRITES)).toEqual([]);
  });
});
