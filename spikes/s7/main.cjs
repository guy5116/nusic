// Spike S7 harness: which permissions do output-device listing, setSinkId and
// queryLocalFonts need under deny-by-default handlers? One run = one allowlist.
//   ALLOW='{"engine":{"request":[],"check":["media:audio"]},"ui":{...}}'  (entry "perm" or "perm:mediaType")
//   UI_SHOW=1 shows the UI window (default hidden). S7_USER_DATA=<dir> reuses a profile (device-id stability).
//   ROUTE=2 (paths in ROUTE_PATHS) / ROUTE=3 play a -60 dBFS tone and read which PulseAudio/PipeWire sink carries it.
// Prints one line `S7RESULT {json}` on stdout, then quits.
const { app, BrowserWindow, protocol, session } = require('electron');
const { mkdtempSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { execFileSync, spawnSync } = require('node:child_process');

app.setPath('userData', process.env.S7_USER_DATA || mkdtempSync(join(tmpdir(), 'nusic-s7-')));
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  { scheme: 'nusic-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const ALLOW = JSON.parse(process.env.ALLOW || '{}');
const kinds = new Map(); // webContents.id -> 'engine' | 'ui'
const log = [];

// Same as src/main/security/origins.ts: WHATWG URL.origin is "null" for custom schemes.
const originOf = (raw) => { try { const u = new URL(raw); return u.host ? `${u.protocol}//${u.host}` : 'null'; } catch { return 'null'; } };

function allowed(kind, mode, permission, mediaType) {
  const list = ALLOW[kind]?.[mode] ?? [];
  return list.some((e) => {
    const [p, mt] = e.split(':');
    return p === permission && (!mt || mt === mediaType);
  });
}

const CSP = {
  engine:
    "default-src 'none'; script-src 'self'; connect-src 'self' nusic-media:; media-src nusic-media: blob:; worker-src 'self' blob:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  ui: "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; worker-src 'self' blob:; media-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function makeWindow(kind, show) {
  const win = new BrowserWindow({
    show,
    width: 400,
    height: 300,
    title: `s7 ${kind}`,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webSecurity: true,
      ...(kind === 'engine'
        ? { backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required' }
        : {}),
    },
  });
  kinds.set(win.webContents.id, kind);
  return win;
}

const ENGINE_PROBE = `(async () => {
  const out = {};
  const list = async () => (await navigator.mediaDevices.enumerateDevices()).map((d) => ({
    kind: d.kind, id: d.deviceId ? d.deviceId.slice(0, 8) : '', label: d.label, fullId: d.deviceId }));
  try { out.devices = await list(); } catch (e) { out.devices = String(e); }
  try { out.speakerSelection = (await navigator.permissions.query({ name: 'speaker-selection' })).state; } catch (e) { out.speakerSelection = e.name; }
  try { out.micPermission = (await navigator.permissions.query({ name: 'microphone' })).state; } catch (e) { out.micPermission = e.name; }
  const outputs = Array.isArray(out.devices) ? out.devices.filter((d) => d.kind === 'audiooutput') : [];
  const target = outputs.find((d) => d.fullId && d.fullId !== 'default' && d.fullId !== 'communications');
  out.target = target ? { id: target.id, label: target.label } : null;
  const sinkTry = async (fn) => { try { await fn(); return 'ok'; } catch (e) { return e.name + ': ' + e.message; } };
  const a = new Audio();
  out.elementSinkDefault = await sinkTry(() => a.setSinkId('default'));
  if (target) out.elementSinkTarget = await sinkTry(() => a.setSinkId(target.fullId));
  out.elementSinkBogus = await sinkTry(() => a.setSinkId('0123456789abcdef'));
  out.elementSinkId = a.sinkId.slice(0, 8);
  const ctx = new AudioContext();
  out.ctxSinkDefault = await sinkTry(() => ctx.setSinkId(''));
  if (target) out.ctxSinkTarget = await sinkTry(() => ctx.setSinkId(target.fullId));
  out.ctxSinkId = typeof ctx.sinkId === 'string' ? ctx.sinkId.slice(0, 8) : JSON.stringify(ctx.sinkId);
  try { const s = await navigator.mediaDevices.getUserMedia({ audio: true }); out.getUserMediaAudio = 'GRANTED ' + s.getTracks().length; s.getTracks().forEach((t) => t.stop()); }
  catch (e) { out.getUserMediaAudio = e.name; }
  try { await navigator.mediaDevices.getUserMedia({ video: true }); out.getUserMediaVideo = 'GRANTED'; }
  catch (e) { out.getUserMediaVideo = e.name; }
  ${['2', '3'].includes(process.env.ROUTE) ? 'await ctx.close(); // keep routing checks to one stream' : ''}
  out.devicesAfter = (await list()).map(({ fullId, ...d }) => d);
  out.devices = Array.isArray(out.devices) ? out.devices.map(({ fullId, ...d }) => d) : out.devices;
  return out;
})()`;

// ROUTE=2: per-path routing check (fresh AudioContext({ sinkId }), element.setSinkId, ctx.setSinkId while running).
const ROUTE2 = (path) => `(async () => {
  const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  const t = outs.find((d) => d.deviceId !== 'default');
  const tone = (ctx) => { const o = ctx.createOscillator(); const g = ctx.createGain(); g.gain.value = 0.001; o.connect(g).connect(ctx.destination); o.start(); o.stop(ctx.currentTime + 2.5); };
  if ('${path}' === 'ctor') { const c = new AudioContext({ sinkId: t.deviceId }); await c.resume(); tone(c); return c.sinkId === t.deviceId; }
  if ('${path}' === 'live') { const c = new AudioContext(); await c.resume(); tone(c); await new Promise((r) => setTimeout(r, 300)); await c.setSinkId(t.deviceId); return c.sinkId === t.deviceId; }
  if ('${path}' === 'resetFirst') { const c = new AudioContext(); await c.setSinkId(''); await c.setSinkId(t.deviceId); await c.resume(); tone(c); return c.sinkId === t.deviceId; }
  if ('${path}' === 'beforeResume') { const c = new AudioContext(); await c.setSinkId(t.deviceId); await c.resume(); tone(c); return c.sinkId === t.deviceId; }
  if ('${path}' === 'element') {
    const n = 48000 * 3, b = new ArrayBuffer(44 + n * 2), v = new DataView(b);
    const w = (o, s) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
    w(0, 'RIFF'); v.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true);
    v.setUint32(24, 48000, true); v.setUint32(28, 96000, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); w(36, 'data'); v.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) v.setInt16(44 + i * 2, Math.round(33 * Math.sin(i * 2 * Math.PI * 440 / 48000)), true); // about -60 dBFS
    const a = new Audio(URL.createObjectURL(new Blob([b], { type: 'audio/wav' }))); await a.setSinkId(t.deviceId); await a.play(); window.__a = a; return a.sinkId === t.deviceId;
  }
})()`;

const UI_PROBE = (label) => `(async () => {
  const out = { label: ${JSON.stringify(label)}, hasUserActivation: navigator.userActivation?.isActive };
  try { out.localFontsState = (await navigator.permissions.query({ name: 'local-fonts' })).state; } catch (e) { out.localFontsState = e.name; }
  try { const f = await window.queryLocalFonts(); out.fonts = f.length; out.families = new Set(f.map((x) => x.family)).size; out.sample = f.slice(0, 3).map((x) => x.family); }
  catch (e) { out.fonts = e.name + ': ' + e.message; }
  try { await navigator.mediaDevices.getUserMedia({ audio: true }); out.getUserMediaAudio = 'GRANTED'; } catch (e) { out.getUserMediaAudio = e.name; }
  try { out.uiDevices = (await navigator.mediaDevices.enumerateDevices()).map((d) => d.kind + (d.label ? '+label' : '')); } catch (e) { out.uiDevices = e.name; }
  return out;
})()`;

// Peak of a sink-input over ~0.4 s, read with parec --monitor-stream (s16 mono). -60 dBFS tone ~ 33.
function peakOf(index) {
  const r = spawnSync('parec', ['--monitor-stream=' + index, '--format=s16le', '--channels=1', '--rate=48000', '--raw', '--latency-msec=50'], { timeout: 600, maxBuffer: 1 << 22 });
  const b = r.stdout ?? Buffer.alloc(0);
  let peak = 0;
  for (let i = 0; i + 1 < b.length; i += 2) peak = Math.max(peak, Math.abs(b.readInt16LE(i)));
  return peak;
}

function sinkOfOurStream() {
  try {
    const inputs = JSON.parse(execFileSync('pactl', ['-f', 'json', 'list', 'sink-inputs'], { encoding: 'utf8' }));
    const sinks = JSON.parse(execFileSync('pactl', ['-f', 'json', 'list', 'sinks'], { encoding: 'utf8' }));
    const name = (idx) => sinks.find((s) => s.index === idx)?.description ?? idx;
    // The audio service is a child process, so match on our process tree via the parent pid chain.
    const ours = (pid) => { try { for (let p = String(pid); p && p !== '1'; p = execFileSync('ps', ['-o', 'ppid=', '-p', p], { encoding: 'utf8' }).trim()) if (p === String(process.pid)) return true; } catch {} return false; };
    return inputs
      .filter((i) => ours(i.properties?.['application.process.id']))
      .map((i) => ({ input: i.index, app: i.properties?.['application.name'], sink: name(i.sink), peak: peakOf(i.index) }));
  } catch (e) {
    return String(e);
  }
}

app.whenReady().then(async () => {
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, permission, cb, details) => {
    const kind = kinds.get(wc.id) ?? '?';
    const ok = allowed(kind, 'request', permission, details.mediaTypes?.[0]);
    log.push({ mode: 'request', kind, permission, ok, origin: originOf(details.requestingUrl),
      mediaTypes: details.mediaTypes });
    cb(ok);
  });
  ses.setPermissionCheckHandler((wc, permission, requestingOrigin, details) => {
    const kind = wc ? (kinds.get(wc.id) ?? '?') : 'null-wc';
    const ok = allowed(kind, 'check', permission, details.mediaType);
    log.push({ mode: 'check', kind, permission, ok, origin: originOf(requestingOrigin), mediaType: details.mediaType });
    return ok;
  });
  ses.setDevicePermissionHandler((d) => {
    log.push({ mode: 'device', kind: '?', permission: d.deviceType, ok: false, origin: d.origin });
    return false;
  });
  protocol.handle('nusic-app', (req) => {
    const kind = new URL(req.url).pathname.startsWith('/engine') ? 'engine' : 'ui';
    return new Response(`<!doctype html><meta charset=utf-8><title>s7 ${kind}</title><body>${kind}`, {
      headers: { 'content-type': 'text/html', 'content-security-policy': CSP[kind] },
    });
  });

  const engine = makeWindow('engine', false);
  const ui = makeWindow('ui', process.env.UI_SHOW === '1');
  await Promise.all([
    engine.loadURL('nusic-app://nusic/engine/index.html'),
    ui.loadURL('nusic-app://nusic/renderer/index.html'),
  ]);
  const result = { allow: ALLOW, electron: process.versions.electron, chrome: process.versions.chrome };
  const mark = (step) => log.push({ step });
  mark('engine');
  result.engine = await engine.webContents.executeJavaScript(ENGINE_PROBE, false);
  if (process.env.ROUTE === '2') {
    result.route2 = {};
    for (const path of (process.env.ROUTE_PATHS || 'ctor,live,element').split(',')) {
      const sinkIdApplied = await engine.webContents.executeJavaScript(ROUTE2(path), false);
      await new Promise((r) => setTimeout(r, 1200));
      result.route2[path] = { sinkIdApplied, streams: sinkOfOurStream() };
      await new Promise((r) => setTimeout(r, 2500));
    }
  }
  if (process.env.ROUTE === '3') {
    // Device picker round trip on one running AudioContext: target -> default ('') -> target.
    const step = (js) => engine.webContents.executeJavaScript(js, false);
    await step(`(async () => { const outs = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
      window.__t = outs.find((d) => d.deviceId !== 'default').deviceId; const c = window.__rc = new AudioContext(); await c.resume();
      const o = c.createOscillator(); const g = c.createGain(); g.gain.value = 0.001; o.connect(g).connect(c.destination); o.start(); })()`);
    result.route3 = [];
    for (const id of ['window.__t', "''", 'window.__t', "'default'"]) {
      const sinkId = await step(`window.__rc.setSinkId(${id}).then(() => window.__rc.sinkId.slice(0, 8), (e) => e.name)`);
      await new Promise((r) => setTimeout(r, 1000));
      result.route3.push({ set: id, sinkId, streams: sinkOfOurStream().map((x) => `#${x.input} ${x.sink.slice(0, 14)} peak=${x.peak}`) });
    }
  }
  mark('ui-no-gesture');
  result.uiNoGesture = await ui.webContents.executeJavaScript(UI_PROBE('no-gesture'), false);
  mark('ui-gesture');
  result.uiGesture = await ui.webContents.executeJavaScript(UI_PROBE('gesture'), true);
  result.log = log;
  process.stdout.write(`S7RESULT ${JSON.stringify(result)}\n`);
  app.quit();
});
setTimeout(() => {
  process.stdout.write('S7RESULT {"error":"timeout"}\n');
  app.exit(2);
}, 45_000);
