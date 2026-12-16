import type { TapReply, TapRequest } from './tap.worklet';

// The fixed audio graph (architecture.md §7). Later phases add nodes between the placeholders,
// so decks, EQ and analysers never need re-plumbing.
//
// deck ─► trackGain ─► fade ─┐   (each deck, deck.ts)
// deck ─► trackGain ─► fade ─┼─► mix ─► normalization ─► EQ chain ─► balance ─► master ─► limiter
// preview ───────────────────┘    └─► tap (worklet)                       analysers ◄─┴─► destination
//
// Per-track loudness belongs on each deck's trackGain, since two tracks sound together during a
// crossfade (ADR-222); `normalization` stays a whole-mix pass-through.

export interface Graph {
  readonly ctx: BaseAudioContext;
  /** Decks connect here. */
  readonly mix: GainNode;
  readonly normalization: GainNode;
  readonly eqIn: GainNode;
  readonly eqOut: GainNode;
  readonly balance: StereoPannerNode;
  readonly master: GainNode;
  readonly limiter: DynamicsCompressorNode;
  readonly analysers: { freq: AnalyserNode; left: AnalyserNode; right: AnalyserNode };
}

export function createGraph(ctx: BaseAudioContext): Graph {
  const mix = ctx.createGain();
  const normalization = ctx.createGain();
  const eqIn = ctx.createGain();
  const eqOut = ctx.createGain();
  const balance = ctx.createStereoPanner();
  const master = ctx.createGain();

  // Always-on safety limiter (security.md §8).
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.1;

  mix.connect(normalization).connect(eqIn);
  eqIn.connect(eqOut); // EQ bands go between these two (Phase 4.3)
  eqOut.connect(balance).connect(master).connect(limiter).connect(ctx.destination);

  const freq = ctx.createAnalyser();
  freq.fftSize = 2048;
  freq.smoothingTimeConstant = 0.6;
  const splitter = ctx.createChannelSplitter(2);
  const left = ctx.createAnalyser();
  const right = ctx.createAnalyser();
  left.fftSize = right.fftSize = 2048;
  limiter.connect(freq);
  limiter.connect(splitter);
  splitter.connect(left, 0);
  splitter.connect(right, 1);

  return {
    ctx,
    mix,
    normalization,
    eqIn,
    eqOut,
    balance,
    master,
    limiter,
    analysers: { freq, left, right },
  };
}

/** Peak absolute sample value currently visible to an analyser, 0..1. */
export function peakLevel(analyser: AnalyserNode): number {
  const buf = new Float32Array(analyser.fftSize);
  analyser.getFloatTimeDomainData(buf);
  let peak = 0;
  for (const v of buf) peak = Math.max(peak, Math.abs(v));
  return peak;
}

/**
 * The engine's AudioWorklet tap on the mix (ADR-221): it sees every deck before the master
 * volume, with frame-exact audio-clock stamps. A side branch into a silent gain, so a fault in
 * the worklet can never silence playback.
 */
export class Tap {
  private id = 0;
  private readonly waiting = new Map<number, (r: TapReply) => void>();

  private constructor(private readonly node: AudioWorkletNode) {
    node.port.onmessage = (e: MessageEvent<TapReply>) => {
      this.waiting.get(e.data.id)?.(e.data);
      this.waiting.delete(e.data.id);
    };
  }

  /** Loads the worklet module (a 'self' URL: the engine CSP blocks blob: worklets). */
  static async attach(ctx: AudioContext, from: AudioNode, moduleUrl: string): Promise<Tap> {
    await ctx.audioWorklet.addModule(moduleUrl);
    const node = new AudioWorkletNode(ctx, 'nusic-tap', { outputChannelCount: [2] });
    const sink = ctx.createGain();
    sink.gain.value = 0;
    from.connect(node).connect(sink).connect(ctx.destination);
    return new Tap(node);
  }

  /** The next `frames` frames (mono), and the audio-clock frame of the first. */
  capture(frames: number): Promise<{ start: number; data: Float32Array }> {
    return this.ask({ frames }).then((r) => ({
      start: r.start,
      data: r.data ?? new Float32Array(),
    }));
  }

  /** The audio-clock frame of the next frame louder than `level`. */
  onset(level: number): Promise<number> {
    return this.ask({ level }).then((r) => r.start);
  }

  private ask(req: { frames: number } | { level: number }): Promise<TapReply> {
    const id = ++this.id;
    return new Promise((resolve) => {
      this.waiting.set(id, resolve);
      this.node.port.postMessage({ id, ...req } satisfies TapRequest);
    });
  }
}
