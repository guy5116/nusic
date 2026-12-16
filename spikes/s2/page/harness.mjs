// S2 experiments. Driven from main.cjs through executeJavaScript: s2.run(step) → JSON.
import { analyzeDecoded, analyzeJoin, beepOnsets } from './analysis.mjs';

const M = 's2-media://f/';
const GAPLESS = ['wav', 'flac', 'mp3', 'cbr.mp3', 'noxing.mp3', 'm4a', 'noelst.m4a', 'ogg', 'opus'];
const LONG = ['long-5min-v0.mp3', 'long-5min-320.mp3', 'long-5min-16-44.flac', 'long-5min-24-96.flac', 'long-5min-256.m4a', 'long-5min-160.opus'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fetchBuf = async (name) => (await fetch(M + name)).arrayBuffer();
const r1 = (v) => +v.toFixed(1);
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// The engine's always-on limiter (src/engine/graph.ts), so the seam passes the real tail of the graph.
function chain(ctx, dest) {
  const mix = ctx.createGain();
  const lim = new DynamicsCompressorNode(ctx, { threshold: -1, knee: 0, ratio: 20, attack: 0.001, release: 0.1 });
  mix.connect(lim).connect(dest);
  return mix;
}

// A running AudioContext with a recorder tap after the limiter. Output is muted after the tap so the
// spike makes no sound, but the hardware path (and its latency) is real.
async function live({ sampleRate, latencyHint = 'playback' } = {}) {
  const ctx = new AudioContext(sampleRate ? { latencyHint, sampleRate } : { latencyHint });
  await ctx.audioWorklet.addModule('worklets.js');
  const rec = new AudioWorkletNode(ctx, 'rec', { outputChannelCount: [2], channelCount: 2, channelCountMode: 'explicit' });
  const mute = new GainNode(ctx, { gain: 0 });
  rec.connect(mute).connect(ctx.destination);
  const mix = chain(ctx, rec);
  await ctx.resume();
  const waiters = {};
  rec.port.onmessage = (e) => { const w = waiters[e.data.type]; delete waiters[e.data.type]; w?.(e.data); };
  const wait = (type, ms) => new Promise((res, rej) => { waiters[type] = res; setTimeout(() => rej(new Error(`timeout ${type}`)), ms); });
  const el = new Audio();
  el.crossOrigin = 'anonymous';
  el.preload = 'auto';
  const elGain = ctx.createGain();
  ctx.createMediaElementSource(el).connect(elGain).connect(mix);
  return {
    ctx, mix, el, elGain,
    onset() { const p = wait('onset', 30000); rec.port.postMessage({ cmd: 'onset' }); return p; },
    record(from, frames) { const p = wait('record', 60000); rec.port.postMessage({ cmd: 'record', from, frames }); return p; },
    clock: () => ({ t0: performance.now(), ts: ctx.getOutputTimestamp(), c0: ctx.currentTime }),
    // renderMs: audio-clock time from the call until the frame is rendered by the graph.
    // audibleMs: until it reaches the device, via getOutputTimestamp (includes output latency).
    latency(clk, frame) {
      const sr = ctx.sampleRate;
      return { renderMs: r1((frame / sr - clk.c0) * 1000), audibleMs: r1(clk.ts.performanceTime + (frame / sr - clk.ts.contextTime) * 1000 - clk.t0) };
    },
    stopEl() { el.pause(); el.removeAttribute('src'); el.load(); },
  };
}

// ---------------------------------------------------------------------------------------------
// WebCodecs (approach c): minimal MP3 demuxer + AudioDecoder → stream worklet.

/** Splits MPEG-1 Layer III frames; on the first call skips ID3v2 and reads the Xing/Info + LAME tag. */
function parseMp3(u8, first) {
  let p = 0, info = null, sampleRate = 0, channels = 0;
  if (first && u8[0] === 0x49 && u8[1] === 0x44 && u8[2] === 0x33)
    p = 10 + (((u8[6] & 0x7f) << 21) | ((u8[7] & 0x7f) << 14) | ((u8[8] & 0x7f) << 7) | (u8[9] & 0x7f));
  const BR = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320], SR = [44100, 48000, 32000];
  const frames = [];
  while (p + 4 <= u8.length) {
    if (u8[p] !== 0xff || (u8[p + 1] & 0xe0) !== 0xe0) { p++; continue; }
    const ver = (u8[p + 1] >> 3) & 3, layer = (u8[p + 1] >> 1) & 3, bri = u8[p + 2] >> 4, sri = (u8[p + 2] >> 2) & 3;
    if (ver !== 3 || layer !== 1 || bri === 0 || bri === 15 || sri === 3) { p++; continue; }
    const sr = SR[sri], len = Math.floor((144000 * BR[bri]) / sr) + ((u8[p + 2] >> 1) & 1), ch = u8[p + 3] >> 6 === 3 ? 1 : 2;
    if (p + len > u8.length) break;
    sampleRate = sr; channels = ch;
    if (first && !frames.length && !info) {
      const x = p + 4 + (ch === 2 ? 32 : 17), tag = String.fromCharCode(...u8.subarray(x, x + 4));
      info = { tag: 'none' };
      if (tag === 'Xing' || tag === 'Info') {
        const flags = u8[x + 7];
        let q = x + 8, nFrames = null;
        if (flags & 1) { nFrames = ((u8[q] << 24) | (u8[q + 1] << 16) | (u8[q + 2] << 8) | u8[q + 3]) >>> 0; q += 4; }
        if (flags & 2) q += 4;
        if (flags & 4) q += 100;
        if (flags & 8) q += 4;
        info = { tag, nFrames, encoder: String.fromCharCode(...u8.subarray(q, q + 9)), delay: (u8[q + 21] << 4) | (u8[q + 22] >> 4), padding: ((u8[q + 22] & 0xf) << 8) | u8[q + 23] };
        p += len; // the Info frame carries no audio
        continue;
      }
    }
    frames.push({ offset: p, size: len });
    p += len;
  }
  return { frames, consumed: p, info, sampleRate, channels };
}

/** Fetches, demuxes and decodes an MP3 progressively, posting PCM to the stream node. */
async function streamMp3(url, track, node, { trim = true, collect = false, signal } = {}) {
  const res = await fetch(url, { signal });
  const reader = res.body.getReader();
  let pending = new Uint8Array(0), first = true, info = null, idx = 0, raw = 0, emitted = 0, skip = 0, keep = Infinity;
  const col = [];
  const dec = new AudioDecoder({
    output: (ad) => {
      const n = ad.numberOfFrames, l = new Float32Array(n), r = new Float32Array(n);
      ad.copyTo(l, { planeIndex: 0, format: 'f32-planar' });
      ad.copyTo(r, { planeIndex: ad.numberOfChannels > 1 ? 1 : 0, format: 'f32-planar' });
      ad.close();
      if (collect) col.push(l.slice());
      const before = raw;
      raw += n;
      const a = Math.max(0, skip - before), b = Math.min(n, skip + keep - before);
      if (b <= a) return;
      const L = l.slice(a, b), R = r.slice(a, b);
      emitted += L.length;
      node.port.postMessage({ cmd: 'chunk', track, l: L, r: R }, [L.buffer, R.buffer]);
    },
    error: (e) => console.log(`AudioDecoder error: ${e.message}`),
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        const merged = new Uint8Array(pending.length + value.length);
        merged.set(pending); merged.set(value, pending.length);
        const p = parseMp3(merged, first);
        if (first && p.sampleRate) {
          first = false;
          info = p.info;
          dec.configure({ codec: 'mp3', sampleRate: p.sampleRate, numberOfChannels: p.channels });
          // LAME convention: content starts at enc_delay + 529 (decoder delay), lasts frames×1152 − delay − padding.
          if (trim && info?.nFrames) { skip = info.delay + 529; keep = info.nFrames * 1152 - info.delay - info.padding; }
        }
        for (const fr of p.frames)
          dec.decode(new EncodedAudioChunk({ type: 'key', timestamp: Math.round((idx++ * 1152e6) / p.sampleRate), data: merged.subarray(fr.offset, fr.offset + fr.size) }));
        pending = merged.slice(p.consumed);
      }
      if (done) break;
    }
    await dec.flush();
  } catch (e) {
    if (e.name !== 'AbortError') throw e;
  } finally {
    if (dec.state !== 'closed') dec.close();
  }
  let collected = null;
  if (collect) {
    collected = new Float32Array(col.reduce((s, c) => s + c.length, 0));
    let o = 0;
    for (const c of col) { collected.set(c, o); o += c.length; }
  }
  return { info, rawFrames: raw, emitted, collected };
}

// ---------------------------------------------------------------------------------------------

const steps = {
  async env() {
    const ctx = new AudioContext({ latencyHint: 'playback' });
    await ctx.resume();
    await sleep(300);
    const support = {};
    const cfgs = {
      mp3: { codec: 'mp3', sampleRate: 44100, numberOfChannels: 2 },
      aac: { codec: 'mp4a.40.2', sampleRate: 44100, numberOfChannels: 2 },
      opus: { codec: 'opus', sampleRate: 48000, numberOfChannels: 2 },
      flac: { codec: 'flac', sampleRate: 44100, numberOfChannels: 2 },
      vorbis: { codec: 'vorbis', sampleRate: 44100, numberOfChannels: 2 },
    };
    for (const [k, cfg] of Object.entries(cfgs)) {
      try { support[k] = (await AudioDecoder.isConfigSupported(cfg)).supported; } catch (e) { support[k] = `${e.name}: ${e.message}`; }
    }
    const tryWorklet = async (url) => { try { await ctx.audioWorklet.addModule(url); return 'allowed'; } catch (e) { return `blocked (${e.name})`; } };
    const blobUrl = URL.createObjectURL(new Blob(['registerProcessor("x",class extends AudioWorkletProcessor{process(){return true}})'], { type: 'text/javascript' }));
    const out = {
      deviceSampleRate: ctx.sampleRate, baseLatencyMs: r1(ctx.baseLatency * 1000), outputLatencyMs: r1(ctx.outputLatency * 1000),
      audioDecoderSupport: support, worklet_self: await tryWorklet('worklets.js'), worklet_blob: await tryWorklet(blobUrl),
      crossOriginIsolated, sharedArrayBuffer: typeof SharedArrayBuffer !== 'undefined',
    };
    await ctx.close();
    return out;
  },

  // Does decodeAudioData trim encoder delay/padding? Frame counts and where the sine starts.
  async decode() {
    const rows = [];
    for (const rate of [44100, 48000])
      for (const fmt of GAPLESS)
        for (const n of [1, 2]) {
          const file = `gapless-${n}.${fmt}`;
          const buf = await new OfflineAudioContext(2, 1, rate).decodeAudioData(await fetchBuf(file));
          rows.push({ file, ctxRate: rate, ...analyzeDecoded(buf.getChannelData(0), rate, 3 * rate) });
        }
    return rows;
  },

  // Approach (b) rendered offline: decode both, start(t0) and start(t0 + duration1).
  async join() {
    const rows = [];
    for (const rate of [44100, 48000])
      for (const fmt of GAPLESS)
        for (const trim of [false, true]) {
          const ctx = new OfflineAudioContext(2, Math.ceil(rate * 6.8), rate);
          const [b1, b2] = await Promise.all([1, 2].map(async (n) => ctx.decodeAudioData(await fetchBuf(`gapless-${n}.${fmt}`))));
          const mix = chain(ctx, ctx.destination);
          const s1 = new AudioBufferSourceNode(ctx, { buffer: b1 }), s2 = new AudioBufferSourceNode(ctx, { buffer: b2 });
          s1.connect(mix); s2.connect(mix);
          const t0 = 0.25;
          let seamT;
          if (!trim) {
            s1.start(t0); seamT = t0 + b1.duration; s2.start(seamT);
          } else {
            // As if Nusic trimmed from LAME/iTunSMPB/pre-skip: use the measured lead, play exactly 3 s.
            const d1 = analyzeDecoded(b1.getChannelData(0), rate, 3 * rate), d2 = analyzeDecoded(b2.getChannelData(0), rate, 3 * rate);
            s1.start(t0, Math.max(0, d1.lead) / rate, 3); seamT = t0 + 3; s2.start(seamT, Math.max(0, d2.lead) / rate);
          }
          const out = await ctx.startRendering();
          rows.push({ fmt, ctxRate: rate, selfTrim: trim, ...analyzeJoin(out.getChannelData(0), rate, Math.round(seamT * rate)) });
        }
    return rows;
  },

  // Click → audio for each approach on 5-minute files (device-rate context, like the engine).
  async latency() {
    const L = await live();
    const rows = [];
    for (const file of [...LONG, 'gapless-1.flac'])
      for (let rep = 0; rep < 3; rep++) {
        {
          const on = L.onset(), clk = L.clock();
          L.el.src = M + file;
          await L.el.play();
          rows.push({ approach: 'a-element', file, rep, ...L.latency(clk, (await on).frame) });
          L.stopEl();
          await sleep(300);
        }
        {
          const on = L.onset(), clk = L.clock();
          const bytes = await fetchBuf(file);
          const tf = performance.now();
          const buf = await L.ctx.decodeAudioData(bytes);
          const td = performance.now();
          const s = new AudioBufferSourceNode(L.ctx, { buffer: buf });
          s.connect(L.mix);
          s.start();
          const lat = L.latency(clk, (await on).frame);
          s.stop(); s.disconnect();
          rows.push({ approach: 'b-decode-first', file, rep, fetchMs: r1(tf - clk.t0), decodeMs: r1(td - tf), realtimeX: r1(buf.duration / ((td - tf) / 1000)), ...lat, decodedMB: r1((buf.length * buf.numberOfChannels * 4) / 1e6) });
          await sleep(300);
        }
      }
    const summary = {};
    for (const r of rows) (summary[`${r.approach} ${r.file}`] ??= []).push(r.audibleMs);
    for (const k in summary) summary[k] = { medianAudibleMs: median(summary[k]), maxAudibleMs: Math.max(...summary[k]) };
    const out = { deviceRate: L.ctx.sampleRate, baseLatencyMs: r1(L.ctx.baseLatency * 1000), outputLatencyMs: r1(L.ctx.outputLatency * 1000), summary, rows };
    await L.ctx.close();
    return out;
  },

  // Live captures at the device rate: (b) buffer→buffer, (a1) element→buffer at the boundary,
  // (a2) element start → same-track handoff to the decoded buffer mid-track.
  async live() {
    const L = await live();
    const sr = L.ctx.sampleRate;
    const out = { deviceRate: sr, bLive: [], a1ElementToBuffer: [], a2Handoff: [] };
    for (const fmt of ['flac', 'mp3', 'm4a']) {
      const [b1, b2] = await Promise.all([1, 2].map(async (n) => L.ctx.decodeAudioData(await fetchBuf(`gapless-${n}.${fmt}`))));
      const startF = Math.round(L.ctx.currentTime * sr) + Math.round(0.3 * sr);
      const s1 = new AudioBufferSourceNode(L.ctx, { buffer: b1 }), s2 = new AudioBufferSourceNode(L.ctx, { buffer: b2 });
      s1.connect(L.mix); s2.connect(L.mix);
      const recP = L.record(startF - 2000, b1.length + b2.length + 4000);
      s1.start(startF / sr); s2.start(startF / sr + b1.duration);
      const r = await recP;
      out.bLive.push({ fmt, ...analyzeJoin(r.l, sr, startF + b1.length - r.start) });
      await sleep(300);
    }
    for (const fmt of ['flac', 'mp3'])
      for (let rep = 0; rep < 3; rep++) {
        const b2P = fetchBuf(`gapless-2.${fmt}`).then((b) => L.ctx.decodeAudioData(b));
        const recP = L.record(Math.round(L.ctx.currentTime * sr), Math.round(4.6 * sr));
        L.el.src = M + `gapless-1.${fmt}`;
        await L.el.play();
        const b2 = await b2P;
        while (L.el.duration - L.el.currentTime > 0.5) await sleep(20);
        // Naive mapping of the element clock onto the audio clock — the only one available.
        const when = L.ctx.currentTime + (L.el.duration - L.el.currentTime);
        const s2 = new AudioBufferSourceNode(L.ctx, { buffer: b2 });
        s2.connect(L.mix);
        s2.start(when);
        const r = await recP;
        const elDuration = L.el.duration;
        L.stopEl();
        out.a1ElementToBuffer.push({ fmt, rep, elDuration, ...analyzeJoin(r.l, sr, Math.round(when * sr) - r.start, { before: 9000, after: 9000 }) });
        await sleep(300);
      }
    for (const file of ['clicks.flac', 'clicks-vbr-xing.mp3'])
      for (let rep = 0; rep < 3; rep++) {
        const bufP = fetchBuf(file).then((b) => L.ctx.decodeAudioData(b));
        L.elGain.gain.cancelScheduledValues(0);
        L.elGain.gain.value = 1;
        const recP = L.record(Math.round(L.ctx.currentTime * sr), Math.round(4.5 * sr));
        L.el.src = M + file;
        await L.el.play();
        const buf = await bufP;
        while (L.el.currentTime < 1.5) await sleep(10);
        const lead = 0.1, T = L.ctx.currentTime + lead, pos = L.el.currentTime + lead;
        const s = new AudioBufferSourceNode(L.ctx, { buffer: buf });
        s.connect(L.mix);
        L.elGain.gain.setValueAtTime(0, T); // hard cut, so beeps before come from the element and after from the buffer
        s.start(T, pos);
        const r = await recP;
        L.stopEl(); s.stop(); s.disconnect();
        const on = beepOnsets(r.l, 0.2, Math.round(0.5 * sr));
        const cut = Math.round(T * sr) - r.start;
        const before = on.filter((x) => x < cut), after = on.filter((x) => x >= cut);
        const ref = before.at(-1);
        const err = after.map((x) => x - ref - Math.round((x - ref) / sr) * sr);
        out.a2Handoff.push({ file, rep, handoffAtSec: r1(pos), elementBeepSpacing: before.length > 1 ? before.at(-1) - before.at(-2) : null, misalignFrames: err, misalignMs: err.map((e) => +((e / sr) * 1000).toFixed(2)) });
        await sleep(300);
      }
    await L.ctx.close();
    return out;
  },

  // Approach (c): WebCodecs AudioDecoder + AudioWorklet, MP3 only (no demuxer needed).
  async webcodecs() {
    const out = { rawDecode: [], join: [], latency: [] };
    // Raw AudioDecoder output: does WebCodecs trim anything? (No demuxer → no trim info is passed.)
    for (const n of [1, 2]) {
      const sink = { port: { postMessage() {} } };
      const r = await streamMp3(M + `gapless-${n}.mp3`, n, sink, { trim: false, collect: true });
      out.rawDecode.push({ file: `gapless-${n}.mp3`, lameTag: r.info, ...analyzeDecoded(r.collected, 44100, 132300) });
    }
    // The worklet runs at the file rate: a 44.1 kHz context (Chromium resamples at the output).
    const L = await live({ sampleRate: 44100 });
    const sr = L.ctx.sampleRate;
    const node = new AudioWorkletNode(L.ctx, 'stream', { numberOfInputs: 0, outputChannelCount: [2] });
    node.connect(L.mix);
    let marks = {};
    node.port.onmessage = (e) => { if (e.data.type === 'trackStart') marks[e.data.track] = e.data.frame; };
    for (const trim of [true, false]) {
      marks = {};
      node.port.postMessage({ cmd: 'reset' });
      const recP = L.record(Math.round(L.ctx.currentTime * sr), Math.round(6.6 * sr));
      const t1 = await streamMp3(M + 'gapless-1.mp3', 1, node, { trim });
      const t2 = await streamMp3(M + 'gapless-2.mp3', 2, node, { trim });
      node.port.postMessage({ cmd: 'eos' });
      const r = await recP;
      out.join.push({ fmt: 'mp3', selfTrimFromLameTag: trim, emitted: [t1.emitted, t2.emitted], ...analyzeJoin(r.l, sr, marks[2] - r.start) });
      await sleep(300);
    }
    for (const file of ['long-5min-v0.mp3', 'long-5min-320.mp3'])
      for (let rep = 0; rep < 3; rep++) {
        node.port.postMessage({ cmd: 'reset' });
        await sleep(50);
        const ac = new AbortController();
        const on = L.onset(), clk = L.clock();
        const done = streamMp3(M + file, `lat${rep}`, node, { signal: ac.signal });
        const lat = L.latency(clk, (await on).frame);
        ac.abort();
        await done.catch(() => {});
        node.port.postMessage({ cmd: 'reset' });
        out.latency.push({ approach: 'c-webcodecs', file, rep, ...lat });
        await sleep(300);
      }
    await L.ctx.close();
    return out;
  },

  // Output latency per latencyHint: element click → audio on a 5-minute MP3.
  async hints() {
    const rows = [];
    for (const latencyHint of ['playback', 'balanced', 'interactive', 0.05]) {
      const L = await live({ latencyHint });
      await sleep(300);
      const lat = [];
      for (let rep = 0; rep < 4; rep++) {
        const on = L.onset(), clk = L.clock();
        L.el.src = M + 'long-5min-v0.mp3';
        await L.el.play();
        lat.push(L.latency(clk, (await on).frame).audibleMs);
        L.stopEl();
        await sleep(300);
      }
      rows.push({ latencyHint, baseLatencyMs: r1(L.ctx.baseLatency * 1000), outputLatencyMs: r1(L.ctx.outputLatency * 1000), elementAudibleMs: lat.slice(1), warmupMs: lat[0] });
      await L.ctx.close();
    }
    return rows;
  },

  // Approach (a) refined: measure where the element really is by cross-correlating its output
  // with the decoded buffer, then hand off sample-aligned. Pink-noise bed gives a sharp peak.
  async align() {
    const L = await live();
    const sr = L.ctx.sampleRate, file = 'long-5min-16-44.flac';
    // Limiter pre-delay between graph input and the recorder tap, measured with an impulse.
    const imp = new AudioBuffer({ length: 64, sampleRate: sr, numberOfChannels: 2 });
    imp.getChannelData(0)[0] = imp.getChannelData(1)[0] = 0.5;
    const X = Math.round(L.ctx.currentTime * sr) + Math.round(0.2 * sr);
    const impRec = L.record(X - 1000, 4000);
    const is = new AudioBufferSourceNode(L.ctx, { buffer: imp });
    is.connect(L.mix);
    is.start(X / sr);
    const ir = await impRec;
    let D = 0;
    for (let i = 1; i < ir.l.length; i++) if (Math.abs(ir.l[i]) > Math.abs(ir.l[D])) D = i;
    D = D + ir.start - X;
    // Best buffer index j for rec[a, a+n) in [j0 - span, j0 + span] (normalized cross-correlation).
    const match = (rec, a, n, ch, j0, span) => {
      let best = -Infinity, bj = j0;
      let er = 0;
      for (let i = 0; i < n; i++) er += rec[a + i] * rec[a + i];
      for (let j = Math.max(0, j0 - span); j <= j0 + span; j++) {
        let c = 0, eb = 0;
        for (let i = 0; i < n; i++) { const b = ch[j + i]; c += rec[a + i] * b; eb += b * b; }
        const v = c / Math.sqrt(er * eb + 1e-12);
        if (v > best) { best = v; bj = j; }
      }
      return { j: bj, corr: +best.toFixed(4) };
    };
    const rows = [];
    for (let rep = 0; rep < 3; rep++)
      for (const mode of ['naive', 'xcorr']) {
        const bufP = fetchBuf(file).then((b) => L.ctx.decodeAudioData(b));
        L.elGain.gain.cancelScheduledValues(0);
        L.elGain.gain.value = 1;
        L.el.src = M + file;
        await L.el.play();
        const buf = await bufP, ch = buf.getChannelData(0);
        while (L.el.currentTime < 1.5) await sleep(10);
        // Naive clock mapping: content(t) = t − K at graph input.
        let K = L.ctx.currentTime - L.el.currentTime, matchCorr = null, xcorrMs = null;
        if (mode === 'xcorr') {
          const t = performance.now();
          const R = Math.round(L.ctx.currentTime * sr) + 2048, n = 2048;
          const rec = await L.record(R, n);
          const m = match(rec.l, 0, n, ch, Math.round((rec.start - D) - K * sr), Math.round(0.1 * sr));
          K = (rec.start - D - m.j) / sr;
          matchCorr = m.corr;
          xcorrMs = r1(performance.now() - t);
        }
        const T = Math.round((L.ctx.currentTime + 0.1) * sr) / sr;
        const s = new AudioBufferSourceNode(L.ctx, { buffer: buf });
        s.connect(L.mix);
        L.elGain.gain.setValueAtTime(0, T); // hard cut
        s.start(T, T - K);
        // Verify: content offset just before vs just after the cut, at the recorder.
        const cut = Math.round(T * sr) + D, n = 2048, from = cut - n - 400;
        const v = await L.record(from, 2 * n + 800);
        const kb = (from - D) - Math.round(K * sr);
        const before = match(v.l, 0, n, ch, kb + (v.start - from), 400);
        const after = match(v.l, n + 800, n, ch, kb + (v.start - from) + n + 800, 400);
        const misalign = (after.j - (n + 800)) - before.j;
        L.stopEl(); s.stop(); s.disconnect();
        rows.push({ mode, rep, misalignFrames: misalign, misalignMs: +((misalign / sr) * 1000).toFixed(2), corrBefore: before.corr, corrAfter: after.corr, matchCorr, xcorrMs });
        await sleep(300);
      }
    await L.ctx.close();
    return { limiterDelayFrames: D, rows };
  },
};

const held = [];
window.s2 = {
  run: (step) => steps[step](),
  async hold(file) {
    const buf = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await fetchBuf(file));
    held.push(buf);
    return { frames: buf.length, rate: buf.sampleRate, channels: buf.numberOfChannels, pcmMB: r1((buf.length * buf.numberOfChannels * 4) / 1e6) };
  },
  release() { held.length = 0; globalThis.gc?.(); },
};
window.s2Ready = true;
