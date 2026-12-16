// AudioWorklet processors for S2, loaded from 'self' (the engine CSP blocks blob: worklets).

// Pass-through tap: reports the first non-silent frame, and records a window of frames.
class Rec extends AudioWorkletProcessor {
  constructor() {
    super();
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'onset') this.onset = true;
      if (m.cmd === 'record')
        this.rec = { from: m.from, l: new Float32Array(m.frames), r: new Float32Array(m.frames), pos: 0, start: -1 };
    };
  }
  process(inputs, outputs) {
    const L = inputs[0][0], R = inputs[0][1] ?? L, out = outputs[0], n = out[0].length;
    if (L) { out[0].set(L); out[1].set(R); }
    if (this.onset && L) {
      for (let i = 0; i < n; i++)
        if (Math.abs(L[i]) > 1e-4 || Math.abs(R[i]) > 1e-4) {
          this.onset = false;
          this.port.postMessage({ type: 'onset', frame: currentFrame + i });
          break;
        }
    }
    const r = this.rec;
    if (r && currentFrame + n > r.from) {
      if (r.start < 0) r.start = currentFrame;
      const take = Math.min(n, r.l.length - r.pos);
      if (L) { r.l.set(L.subarray(0, take), r.pos); r.r.set(R.subarray(0, take), r.pos); }
      r.pos += take;
      if (r.pos >= r.l.length) {
        this.port.postMessage({ type: 'record', start: r.start, l: r.l, r: r.r }, [r.l.buffer, r.r.buffer]);
        this.rec = null;
      }
    }
    return true;
  }
}
registerProcessor('rec', Rec);

// Streaming player (approach c): plays queued PCM chunks back to back; reports where each track
// starts on the audio clock and counts underruns.
// ponytail: unbounded queue fed by postMessage; a real deck needs backpressure (a few seconds ahead)
// and an in-worklet resampler when the file rate differs from the context rate.
class Stream extends AudioWorkletProcessor {
  constructor() {
    super();
    this.q = []; this.off = 0; this.seen = new Set(); this.playing = false; this.underruns = 0;
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.cmd === 'chunk') this.q.push(m);
      if (m.cmd === 'reset') { this.q = []; this.off = 0; this.seen.clear(); this.playing = false; this.underruns = 0; this.eos = false; }
      if (m.cmd === 'eos') this.eos = true;
      if (m.cmd === 'stats') this.port.postMessage({ type: 'stats', underruns: this.underruns });
    };
  }
  process(_, outputs) {
    const out = outputs[0], n = out[0].length;
    let i = 0;
    while (i < n && this.q.length) {
      const c = this.q[0];
      if (!this.seen.has(c.track)) {
        this.seen.add(c.track);
        this.port.postMessage({ type: 'trackStart', track: c.track, frame: currentFrame + i });
      }
      const take = Math.min(n - i, c.l.length - this.off);
      out[0].set(c.l.subarray(this.off, this.off + take), i);
      out[1].set(c.r.subarray(this.off, this.off + take), i);
      i += take; this.off += take;
      if (this.off >= c.l.length) { this.q.shift(); this.off = 0; }
    }
    if (i > 0) this.playing = true;
    if (this.playing && i < n && !this.eos) this.underruns++;
    return true;
  }
}
registerProcessor('stream', Stream);
