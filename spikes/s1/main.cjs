// Spike S1 harness: what does Chromium's MediaSession -> MPRIS bridge expose from a hidden,
// sandboxed engine-like window, and do D-Bus calls reach navigator.mediaSession handlers?
//   SCENARIO=element | element-webaudio | buffer | buffer+muted-element | buffer+silent-element |
//            buffer+vol0-element | buffer+anchor-webaudio | metadata-only
//   PAUSE_WAIT=<ms> how long to stay paused before checking the session is still there (default 3000).
//   SHOW=1 shows the window (default hidden, like the engine). ART=media|data|blob picks the artwork URL.
//   DESKTOP_NAME=nusic.desktop calls app.setDesktopName. HOLD=<ms> skips D-Bus probing and prints
//   actions as they arrive (manual media-key / Windows SMTC checks).
// Prints one line `S1RESULT {json}` on stdout, then quits. Plays at most a -60 dBFS tone.
const { app, BrowserWindow, protocol } = require('electron');
const { execFile } = require('node:child_process');
const { mkdtempSync, readFileSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');

app.setPath('userData', mkdtempSync(join(tmpdir(), 'nusic-s1-')));
app.enableSandbox();
app.setName('Nusic');
// DISABLE_FEATURES=MediaSessionService checks the switch an own-MPRIS design would need to silence Chromium's.
if (process.env.DISABLE_FEATURES) app.commandLine.appendSwitch('disable-features', process.env.DISABLE_FEATURES);
if (process.platform === 'win32') app.setAppUserModelId('io.github.owner.nusic'); // mirrors src/main/index.ts
if (process.env.DESKTOP_NAME) app.setDesktopName(process.env.DESKTOP_NAME); // does MPRIS DesktopEntry follow it?
protocol.registerSchemesAsPrivileged([
  { scheme: 'nusic-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  {
    scheme: 'nusic-media',
    privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true },
  },
]);

const SCENARIO = process.env.SCENARIO || 'element';
const COVER = join(__dirname, '../../tests/fixtures/generated/audio/cover.png');
// The engine CSP from security.md §2 (no img-src: artwork fetches must not need one).
const ENGINE_CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self' nusic-media:; media-src nusic-media: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const sh = (cmd, args) =>
  new Promise((resolve) =>
    execFile(cmd, args, { timeout: 5000 }, (err, stdout, stderr) =>
      resolve({ ok: !err, out: stdout.trim(), err: (stderr || (err && err.message) || '').trim() }),
    ),
  );
const busctl = (...args) => sh('busctl', ['--user', ...args]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MP = '/org/mpris/MediaPlayer2';
const PLAYER = 'org.mpris.MediaPlayer2.Player';

// Plain JS view of busctl --json=short variants.
const plain = (v) => {
  if (v && typeof v === 'object' && 'type' in v && 'data' in v) return plain(v.data);
  if (Array.isArray(v)) return v.map(plain);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, plain(x)]));
  return v;
};

async function ourMprisNames() {
  const r = await busctl('--json=short', 'call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'ListNames');
  const names = JSON.parse(r.out).data[0].filter((n) => n.startsWith('org.mpris.MediaPlayer2.'));
  const mine = [];
  for (const n of names) {
    const p = await busctl('--json=short', 'call', 'org.freedesktop.DBus', '/org/freedesktop/DBus', 'org.freedesktop.DBus', 'GetConnectionUnixProcessID', 's', n);
    if (p.ok && JSON.parse(p.out).data[0] === process.pid) mine.push(n);
  }
  return mine;
}

async function getAll(name, iface) {
  const r = await busctl('--json=short', 'call', name, MP, 'org.freedesktop.DBus.Properties', 'GetAll', 's', iface);
  return r.ok ? plain(JSON.parse(r.out).data[0]) : { error: r.err };
}

async function introspect(name) {
  const r = await busctl('introspect', name, MP, PLAYER);
  const x = await busctl('call', name, MP, 'org.freedesktop.DBus.Introspectable', 'Introspect');
  const lines = r.out.split('\n').filter((l) => l.trim().startsWith('.')).map((l) => l.replace(/\s+/g, ' ').trim());
  return lines.length ? lines : { busctlIntrospect: (r.err || r.out).slice(0, 300), xml: (x.out || x.err).slice(0, 1500) };
}

// Page-side scenario setup. Everything is driven with executeJavaScript (the CSP blocks inline script).
const PAGE_SETUP = (scenario, art) => `(async () => {
  const S = ${JSON.stringify(scenario)};
  window.__actions = [];
  const wav = (seconds, amp) => {
    const n = 48000 * seconds, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(amp * Math.sin(i * 2 * Math.PI * 440 / 48000)), true);
    return URL.createObjectURL(new Blob([b], { type: 'audio/wav' }));
  };
  const ctx = new AudioContext(); await ctx.resume();
  const st = window.__st = { ctx, el: null, src: null, track: 1 };
  const AUDIBLE = 33; // int16 amplitude of about -60 dBFS
  if (S === 'element' || S === 'element-webaudio') {
    st.el = new Audio(wav(4, AUDIBLE)); st.el.loop = true;
    if (S === 'element-webaudio') { st.el.crossOrigin = 'anonymous'; ctx.createMediaElementSource(st.el).connect(ctx.destination); }
  }
  if (S.startsWith('buffer')) {
    const buf = ctx.createBuffer(1, 48000 * 2, 48000); const d = buf.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = 0.001 * Math.sin(i * 2 * Math.PI * 440 / 48000);
    st.src = ctx.createBufferSource(); st.src.buffer = buf; st.src.loop = true; st.src.connect(ctx.destination); st.src.start();
    if (S === 'buffer+muted-element') { st.el = new Audio(wav(4, AUDIBLE)); st.el.muted = true; }
    if (S === 'buffer+silent-element') st.el = new Audio(wav(4, 0));
    if (S === 'buffer+vol0-element') { st.el = new Audio(wav(4, AUDIBLE)); st.el.volume = 0; }
    if (S === 'buffer+anchor-webaudio') { // silent element routed into the graph: no second OS stream
      st.el = new Audio(wav(4, 0)); st.el.crossOrigin = 'anonymous'; ctx.createMediaElementSource(st.el).connect(ctx.destination); }
    if (st.el) st.el.loop = true;
  }
  if (st.el) await st.el.play();
  const meta = (n) => new MediaMetadata({ title: 'Spike Track ' + n, artist: 'Spike Artist', album: 'Spike Album',
    artwork: [{ src: ${JSON.stringify(art)}, sizes: '600x600', type: 'image/png' }] });
  const ms = navigator.mediaSession;
  ms.metadata = meta(1);
  ms.playbackState = S === 'metadata-only' ? 'none' : 'playing';
  try { ms.setPositionState({ duration: 180, position: 30, playbackRate: 1 }); } catch (e) { window.__actions.push('positionState error ' + e.name); }
  const pause = async () => { if (st.el) st.el.pause(); if (st.src) await ctx.suspend(); ms.playbackState = 'paused'; };
  const play = async () => { if (st.src) await ctx.resume(); if (st.el) await st.el.play(); ms.playbackState = 'playing'; };
  const handlers = {
    play, pause, stop: pause,
    nexttrack: () => { st.track++; ms.metadata = meta(st.track); },
    previoustrack: () => { st.track = Math.max(1, st.track - 1); ms.metadata = meta(st.track); },
    seekto: (d) => ms.setPositionState({ duration: 180, position: d.seekTime, playbackRate: 1 }),
    seekforward: () => {}, seekbackward: () => {},
  };
  for (const [a, fn] of Object.entries(handlers)) {
    try { ms.setActionHandler(a, (d) => { const { action, ...rest } = d || {}; window.__actions.push(a + (Object.keys(rest).length ? ' ' + JSON.stringify(rest) : '')); fn(d); }); }
    catch (e) { window.__actions.push('setActionHandler ' + a + ' ' + e.name); }
  }
  return { ctx: ctx.state, el: st.el ? { paused: st.el.paused, muted: st.el.muted, volume: st.el.volume } : null };
})()`;

app.whenReady().then(async () => {
  protocol.handle('nusic-app', () =>
    new Response('<!doctype html><meta charset=utf-8><title>Nusic engine</title>', {
      headers: { 'content-type': 'text/html', 'content-security-policy': ENGINE_CSP },
    }),
  );
  let artFetches = 0;
  protocol.handle('nusic-media', () => {
    artFetches++;
    return new Response(readFileSync(COVER), { headers: { 'content-type': 'image/png', 'access-control-allow-origin': 'nusic-app://nusic' } });
  });

  const win = new BrowserWindow({
    show: process.env.SHOW === '1',
    title: 'Nusic engine',
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false, webSecurity: true,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    },
  });
  await win.loadURL('nusic-app://nusic/engine/index.html');
  const js = (code) => win.webContents.executeJavaScript(code, false);
  // ART=media: the custom-scheme URL itself; data: inline; blob: the page fetches nusic-media:// and hands over a blob: URL.
  const art = process.env.ART === 'data'
    ? 'data:image/png;base64,' + readFileSync(COVER).toString('base64')
    : process.env.ART === 'blob'
      ? await js("fetch('nusic-media://cover/1').then((r) => r.blob()).then((b) => URL.createObjectURL(b))")
      : 'nusic-media://cover/1';

  const result = { scenario: SCENARIO, shown: process.env.SHOW === '1', art: process.env.ART || 'media', pid: process.pid,
    electron: process.versions.electron, chrome: process.versions.chrome };
  result.setup = await js(PAGE_SETUP(SCENARIO, art));
  if (process.env.HOLD) {
    // Manual mode (Windows SMTC, real media keys): keep playing, print each action as it arrives.
    await sleep(1500);
    const own = process.platform === 'linux' ? (await ourMprisNames())[0] : 'n/a';
    // Only ever send D-Bus calls to this name: other Electron apps on the bus are chromium.instance<their pid>.
    console.log(`holding ${process.env.HOLD} ms; scenario ${SCENARIO}; own MPRIS name ${own}; use media keys / the OS media overlay now`);
    let seen = 0;
    const t = setInterval(async () => {
      const acts = await js(`window.__actions.slice(${seen})`);
      seen += acts.length;
      for (const a of acts) console.log(`${new Date().toISOString()} action: ${a}`);
    }, 250);
    await sleep(Number(process.env.HOLD));
    clearInterval(t);
    app.quit();
    return;
  }
  await sleep(1500);

  const names = await ourMprisNames();
  result.names = names;
  const name = names[0];
  if (!name) {
    result.verdict = 'no MPRIS service for this process';
  } else {
    result.root = await getAll(name, 'org.mpris.MediaPlayer2');
    result.introspect = await introspect(name);
    result.player = await getAll(name, PLAYER);
    result.artFetches = artFetches;
    // Writable? Try each property, read it back.
    result.writes = {};
    for (const [prop, sig, val] of [['Shuffle', 'b', 'true'], ['LoopStatus', 's', 'Playlist'], ['Volume', 'd', '0.5'], ['Rate', 'd', '1.0']]) {
      const w = await busctl('set-property', name, MP, PLAYER, prop, sig, val);
      const after = await getAll(name, PLAYER);
      result.writes[prop] = { ok: w.ok, err: w.err || undefined, after: after[prop] };
    }
    // Calls: each should reach a navigator.mediaSession action handler.
    result.calls = [];
    const status = async () => (await getAll(name, PLAYER)).PlaybackStatus;
    const call = async (method, ...args) => {
      const before = (await js('window.__actions.length'));
      const r = await busctl('call', '--', name, MP, PLAYER, method, ...args);
      await sleep(700);
      const acts = await js(`window.__actions.slice(${before})`);
      const p = await getAll(name, PLAYER);
      result.calls.push({ method: [method, ...args].join(' '), ok: r.ok, err: r.err || undefined, actions: acts,
        status: p.PlaybackStatus, title: p.Metadata?.['xesam:title'], art: p.Metadata?.['mpris:artUrl'], position: p.Position });
    };
    await call('Pause');
    const wait = Number(process.env.PAUSE_WAIT || 3000);
    await sleep(wait); // does a paused session stay on the bus?
    result.pausedAfter3s = { waitedMs: wait, names: await ourMprisNames(), status: await status() };
    await call('Play');
    await call('PlayPause');
    await call('PlayPause');
    await call('Next');
    await call('Previous');
    await call('Seek', 'x', '5000000');
    await call('Seek', 'x', '-3000000');
    await call('SetPosition', 'ox', result.player.Metadata?.['mpris:trackid'] || '/', '60000000');
    await call('Stop');
    result.metadataAfter = (await getAll(name, PLAYER)).Metadata;
  }
  result.pageActions = await js('window.__actions');
  process.stdout.write(`S1RESULT ${JSON.stringify(result)}\n`);
  app.quit();
});
setTimeout(() => {
  process.stdout.write('S1RESULT {"error":"timeout"}\n');
  app.exit(2);
}, Number(process.env.PAUSE_WAIT || 0) + Number(process.env.HOLD || 0) + 60_000);
