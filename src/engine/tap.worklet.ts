// The engine's AudioWorklet tap (ADR-008, ADR-221): passes audio through untouched and, when
// asked, captures frames (mono, the mean of the channels) with the audio-clock frame of the
// first one, or reports the first frame louder than a level. A bundled file served from
// nusic-app://: the engine CSP blocks blob: worklets.

// The AudioWorkletGlobalScope, which TypeScript's DOM library does not describe.
declare const currentFrame: number;
declare function registerProcessor(name: string, ctor: new () => Processor): void;
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
interface Processor extends AudioWorkletProcessor {
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** `frames`: capture that many; `level`: report the first frame above it. */
export type TapRequest = { id: number; frames: number } | { id: number; level: number };
/** `start` is the audio-clock frame of `data[0]`, or of the loud frame. */
export interface TapReply {
  id: number;
  start: number;
  data?: Float32Array;
}

/** Requests run side by side: the handoff's capture and a test's recording, say. */
class Tap extends AudioWorkletProcessor implements Processor {
  private captures: { id: number; data: Float32Array; at: number; start: number }[] = [];
  private onsets: { id: number; level: number }[] = [];

  constructor() {
    super();
    this.port.onmessage = (e: MessageEvent<TapRequest>) => {
      const r = e.data;
      if ('frames' in r)
        this.captures.push({ id: r.id, data: new Float32Array(r.frames), at: 0, start: -1 });
      else this.onsets.push({ id: r.id, level: r.level });
    };
  }

  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
    const input = inputs[0] ?? [];
    const output = outputs[0] ?? [];
    output.forEach((ch, c) => {
      const from = input[c] ?? input[0];
      if (from) ch.set(from);
    });
    const n = output[0]?.length ?? 128;
    if (!this.captures.length && !this.onsets.length) return true;
    const mono = new Float32Array(n);
    for (const ch of input)
      for (let i = 0; i < n; i++) mono[i] = (mono[i] ?? 0) + (ch[i] ?? 0) / input.length;
    this.captures = this.captures.filter((c) => {
      if (c.start < 0) c.start = currentFrame;
      const take = mono.subarray(0, Math.min(n, c.data.length - c.at));
      c.data.set(take, c.at);
      c.at += take.length;
      if (c.at < c.data.length) return true;
      this.port.postMessage({ id: c.id, start: c.start, data: c.data } satisfies TapReply, [
        c.data.buffer,
      ]);
      return false;
    });
    this.onsets = this.onsets.filter((o) => {
      const i = mono.findIndex((v) => Math.abs(v) > o.level);
      if (i < 0) return true;
      this.port.postMessage({ id: o.id, start: currentFrame + i } satisfies TapReply);
      return false;
    });
    return true;
  }
}

registerProcessor('nusic-tap', Tap);
