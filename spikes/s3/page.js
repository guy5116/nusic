// Injected into the engine window by run.ts (plain JS on purpose: tsx would add helpers that do not
// exist in the page). Plays nusic-media:// through the same path as the engine (an <audio> with
// crossOrigin → MediaElementAudioSourceNode) and records what reaches Web Audio, together with the
// element's currentTime, so run.ts can tell where the audio really is.
(() => {
  const SR = 48000;
  const BLOCK = 1024;
  const ctx = new AudioContext({ sampleRate: SR, latencyHint: 'interactive' });
  const once = (el, ev) => new Promise((r) => el.addEventListener(ev, r, { once: true }));
  const b64 = (f32) => {
    const u8 = new Uint8Array(f32.buffer);
    let s = '';
    for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(s);
  };
  let cur = null;

  const s3 = {
    sampleRate: () => ctx.sampleRate,
    async open(src, crossOrigin = true) {
      await ctx.resume();
      if (cur) cur.close();
      const a = new Audio();
      if (crossOrigin) a.crossOrigin = 'anonymous';
      a.preload = 'auto';
      const events = [];
      const t0 = performance.now();
      for (const ev of ['loadedmetadata', 'durationchange', 'seeked', 'ended', 'error', 'stalled', 'waiting'])
        a.addEventListener(ev, () =>
          events.push({ ev, ms: Math.round(performance.now() - t0), ct: a.currentTime, dur: a.duration }),
        );
      const node = ctx.createMediaElementSource(a);
      const analyser = new AnalyserNode(ctx, { fftSize: 2048 });
      const lp1 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5000 });
      const lp2 = new BiquadFilterNode(ctx, { type: 'lowpass', frequency: 5000 });
      const sp = ctx.createScriptProcessor(BLOCK, 2, 1);
      node.connect(analyser);
      node.connect(lp1).connect(lp2).connect(sp).connect(ctx.destination); // sp writes nothing: silent
      const rec = { on: false, chunks: [], meta: [], peak: 0 };
      sp.onaudioprocess = (e) => {
        if (!rec.on) return;
        const x = e.inputBuffer.getChannelData(0);
        rec.chunks.push(new Float32Array(x));
        rec.meta.push([e.playbackTime, a.currentTime, a.paused ? 1 : 0]);
      };
      const loaded = Promise.race([
        once(a, 'loadedmetadata'),
        once(a, 'error').then(() => {
          throw new Error(`media error ${a.error?.code} ${a.error?.message}`);
        }),
      ]);
      a.src = src;
      await loaded;
      cur = {
        a,
        rec,
        analyser,
        events,
        close() {
          a.pause();
          a.removeAttribute('src');
          a.load();
          node.disconnect();
          sp.disconnect();
          sp.onaudioprocess = null;
        },
      };
      return { duration: a.duration };
    },

    /** Peak of the unfiltered signal over `ms` of playback from `at` (CORS check). */
    async peak(at, ms) {
      const { a, analyser } = cur;
      a.currentTime = at;
      await once(a, 'seeked');
      await a.play();
      const buf = new Float32Array(analyser.fftSize);
      let peak = 0;
      const end = performance.now() + ms;
      while (performance.now() < end) {
        analyser.getFloatTimeDomainData(buf);
        for (const v of buf) peak = Math.max(peak, Math.abs(v));
        await new Promise((r) => setTimeout(r, 20));
      }
      a.pause();
      return peak;
    },

    /** Seek (paused) to `t`, play, record `sec` seconds of audio. `t === null` plays from where it is. */
    async segment(t, sec) {
      const { a, rec } = cur;
      a.pause();
      if (t !== null) {
        const seeked = once(a, 'seeked');
        a.currentTime = t;
        await seeked;
      }
      const seekedCt = a.currentTime;
      rec.chunks = [];
      rec.meta = [];
      rec.on = true;
      await a.play();
      const deadline = performance.now() + sec * 1000 + 5000;
      while (rec.meta.filter((m) => !m[2]).length * BLOCK < sec * SR && !a.ended && performance.now() < deadline)
        await new Promise((r) => setTimeout(r, 20));
      // a few more blocks so the tail of the recording is complete
      await new Promise((r) => setTimeout(r, 100));
      a.pause();
      rec.on = false;
      const pcm = new Float32Array(rec.chunks.length * BLOCK);
      rec.chunks.forEach((c, i) => pcm.set(c, i * BLOCK));
      return { t, seekedCt, ended: a.ended, endCt: a.currentTime, duration: a.duration, meta: rec.meta, pcm: b64(pcm) };
    },

    events: () => cur.events.splice(0),
    close: () => {
      cur?.close();
      cur = null;
    },

    /** fetch() from the engine origin (CORS mode), one result per [label, init]. */
    async probe(u, cases) {
      const out = [];
      for (const [label, init] of cases) {
        try {
          const res = await fetch(u, init);
          const h = (k) => res.headers.get(k);
          const body = init.method === 'HEAD' ? null : (await res.arrayBuffer()).byteLength;
          out.push({ label, status: res.status, length: h('content-length'), range: h('content-range'), acceptRanges: h('accept-ranges'), type: h('content-type'), body });
        } catch (e) {
          out.push({ label, error: String(e) });
        }
      }
      return out;
    },
  };
  window.__s3 = s3;
})();
