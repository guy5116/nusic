// S2 harness: a hidden, sandboxed window with the engine's CSP, a Range+CORS media scheme like
// nusic-media://, and the experiments in page/harness.mjs. Results → spikes/s2/out/results.json.
// Run: node_modules/.bin/electron spikes/s2/main.cjs [--only=env,decode,join,latency,live,align,hints,webcodecs,memory]
const { app, BrowserWindow, protocol } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');

const PAGE = path.join(__dirname, 'page');
const OUT = path.join(__dirname, 'out');
const FIXTURES = [path.join(__dirname, '../../tests/fixtures/generated/audio'), OUT];
const ORIGIN = 's2-app://s2';
// Same directives as the engine window (src/main/security/csp.ts), scheme renamed.
const CSP =
  "default-src 'none'; script-src 'self'; connect-src 'self' s2-media:; media-src s2-media: blob:; " +
  "worker-src 'self' blob:; form-action 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'";
const MIME = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.mp3': 'audio/mpeg', '.flac': 'audio/flac', '.wav': 'audio/wav', '.m4a': 'audio/mp4', '.ogg': 'audio/ogg', '.opus': 'audio/ogg' };

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'nusic-s2-')));
app.commandLine.appendSwitch('js-flags', '--expose-gc');
protocol.registerSchemesAsPrivileged([
  { scheme: 's2-app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
  { scheme: 's2-media', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
]);
app.enableSandbox();

function serveApp(req) {
  const file = path.join(PAGE, path.basename(new URL(req.url).pathname));
  if (!fs.existsSync(file)) return new Response(null, { status: 404 });
  const headers = { 'Content-Type': MIME[path.extname(file)] ?? 'application/octet-stream', 'Content-Security-Policy': CSP };
  return new Response(fs.readFileSync(file), { headers });
}

function serveMedia(req) {
  const name = path.basename(decodeURIComponent(new URL(req.url).pathname));
  const file = FIXTURES.map((d) => path.join(d, name)).find((f) => fs.existsSync(f));
  const headers = new Headers({ 'Access-Control-Allow-Origin': ORIGIN, 'Accept-Ranges': 'bytes', Vary: 'Origin' });
  headers.set('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges');
  if (!file) return new Response(null, { status: 404, headers });
  const size = fs.statSync(file).size;
  headers.set('Content-Type', MIME[path.extname(file)] ?? 'application/octet-stream');
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('Range') ?? '');
  let start = 0, end = size - 1;
  if (m) {
    if (m[1] === '') start = size - Number(m[2]);
    else { start = Number(m[1]); if (m[2] !== '') end = Math.min(Number(m[2]), size - 1); }
    headers.set('Content-Range', `bytes ${start}-${end}/${size}`);
  }
  headers.set('Content-Length', String(end - start + 1));
  return new Response(Readable.toWeb(fs.createReadStream(file, { start, end })), { status: m ? 206 : 200, headers });
}

async function main() {
  protocol.handle('s2-app', serveApp);
  protocol.handle('s2-media', serveMedia);
  const win = new BrowserWindow({
    show: false,
    webPreferences: {
      contextIsolation: true, sandbox: true, nodeIntegration: false,
      backgroundThrottling: false, autoplayPolicy: 'no-user-gesture-required',
    },
  });
  win.webContents.on('console-message', (e) => console.log('[page]', e.message));
  await win.loadURL(`${ORIGIN}/index.html`);
  const pid = win.webContents.getOSProcessId();
  const rssMB = () => {
    const m = app.getAppMetrics().find((p) => p.pid === pid);
    return m ? +(m.memory.workingSetSize / 1024).toFixed(1) : null;
  };
  const run = (js) => win.webContents.executeJavaScript(js, true);
  await run('window.s2Ready');

  const onlyArg = process.argv.find((a) => a.startsWith('--only='));
  const only = onlyArg ? onlyArg.slice(7).split(',') : ['env', 'decode', 'join', 'latency', 'live', 'align', 'hints', 'webcodecs', 'memory'];
  const results = {};
  for (const step of only) {
    const t = Date.now();
    if (step === 'memory') {
      // Renderer RSS around holding decoded 5-minute buffers (decodeAudioData at the device rate).
      const rows = [];
      await run('s2.release()');
      const base = rssMB();
      for (const [i, f] of ['long-5min-16-44.flac', 'long-5min-v0.mp3', 'long-5min-256.m4a'].entries()) {
        const info = await run(`s2.hold(${JSON.stringify(f)})`);
        await new Promise((r) => setTimeout(r, 500));
        rows.push({ held: i + 1, file: f, ...info, rssMB: rssMB(), deltaFromBaseMB: +(rssMB() - base).toFixed(1) });
      }
      await run('s2.release()');
      await new Promise((r) => setTimeout(r, 1000));
      results.memory = { baseRssMB: base, rows, afterReleaseRssMB: rssMB() };
    } else {
      results[step] = await run(`s2.run(${JSON.stringify(step)})`);
    }
    console.log(`[main] ${step} done in ${Date.now() - t} ms`);
  }
  results.meta = { electron: process.versions.electron, chrome: process.versions.chrome, platform: `${process.platform} ${os.release()}`, date: new Date().toISOString() };
  const outFile = path.join(OUT, onlyArg ? `results-${only.join('_')}.json` : 'results.json');
  fs.writeFileSync(outFile, JSON.stringify(results, null, 1));
  console.log(`[main] wrote ${outFile}`);
  win.destroy();
  app.quit();
}

app.whenReady().then(main).catch((e) => { console.error(e); app.exit(1); });
