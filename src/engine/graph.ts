import type { Eq } from '../shared/eq';
import type { TapReply, TapRequest } from './tap.worklet';

// The fixed audio graph (architecture.md §7). Later phases add nodes between the placeholders,
// so decks, EQ and analysers never need re-plumbing.
//
// deck ─► trackGain ─► fade ─┐   (each deck, deck.ts)
// deck ─► trackGain ─► fade ─┴─► mix ─► sleep ─┬─► eqIn (preamp) ─► EQ filters ─► eqOut ─┐
// preview ─────────────────────────────────────┘                                        │
//            ┌────────────────────────────────────────────────────────────────────────────────┘
//            └─► mono ─► stereo ─► split ─► balance L/R ─► merge ─► master ─► limiter ─┐
//                                                destination ◄─┬─ ceiling ◄──────────────────┘
//                                                   analysers ◄─┘
// The tap (worklet) is a side branch on the mix.
//
// Per-track loudness belongs on each deck's trackGain, since two tracks sound together during a
// crossfade (ADR-222). The whole-mix stage after the mix is the sleep timer's fade (ADR-252); a
// preview joins after it, so a clip is never faded.

/**
 * The ceiling's curve (ADR-245): exactly linear up to KNEE, then bending toward CEIL. A
 * WaveShaper maps input beyond ±1 to the curve's ends, so no output sample can pass ±CEIL. The
 * limiter keeps ordinary peaks below the knee (0 dBFS in comes out near −0.4 dBFS); only what
 * gets past its attack is bent.
 */
const KNEE = 0.97;
const CEIL = 0.99;
const CEILING_CURVE = (() => {
  const n = 4097;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = -1 + (2 * i) / (n - 1);
    const over = Math.abs(x) - KNEE;
    curve[i] =
      over <= 0 ? x : Math.sign(x) * (KNEE + (CEIL - KNEE) * Math.tanh(over / (CEIL - KNEE)));
  }
  return curve;
})();

/** EQ and balance changes ramp with this time constant, so a slider drag never clicks. */
const RAMP_SECONDS = 0.02;

export interface Graph {
  readonly ctx: BaseAudioContext;
  /** Decks connect here. */
  readonly mix: GainNode;
  /** The sleep timer fades the whole mix out here (phase-4 §4.4). */
  readonly sleep: GainNode;
  /** Where the EQ starts; its gain is the preamp. */
  readonly eqIn: GainNode;
  readonly eqOut: GainNode;
  /** The EQ's filters, eqIn → … → eqOut (`setEq`). */
  eq: BiquadFilterNode[];
  /** Down-mixes to one channel while mono is on (`setBalance`). */
  readonly mono: GainNode;
  /** Each channel's level: balance (ADR-244). */
  readonly balance: { left: GainNode; right: GainNode };
  readonly master: GainNode;
  readonly limiter: DynamicsCompressorNode;
  /** After the limiter: no sample leaves above full scale (ADR-245). */
  readonly ceiling: WaveShaperNode;
  readonly analysers: { freq: AnalyserNode; left: AnalyserNode; right: AnalyserNode };
}

export function createGraph(ctx: BaseAudioContext): Graph {
  const mix = ctx.createGain();
  const sleep = ctx.createGain();
  const eqIn = ctx.createGain();
  const eqOut = ctx.createGain();
  const mono = ctx.createGain();
  // Two channels from here: a mono signal (mono on, or a mono file) is up-mixed to both sides,
  // more than two are down-mixed, as speakers. The split itself only counts channels.
  const stereo = ctx.createGain();
  stereo.channelCount = 2;
  stereo.channelCountMode = 'explicit';
  const split = ctx.createChannelSplitter(2);
  const left = ctx.createGain();
  const right = ctx.createGain();
  const merge = ctx.createChannelMerger(2);
  const master = ctx.createGain();

  // Always-on safety limiter (security.md §8).
  const limiter = ctx.createDynamicsCompressor();
  limiter.threshold.value = -1;
  limiter.knee.value = 0;
  limiter.ratio.value = 20;
  limiter.attack.value = 0.001;
  limiter.release.value = 0.1;

  mix.connect(sleep).connect(eqIn);
  eqIn.connect(eqOut); // until `setEq` puts filters between them
  eqOut.connect(mono).connect(stereo).connect(split);
  split.connect(left, 0).connect(merge, 0, 0);
  split.connect(right, 1).connect(merge, 0, 1);
  const ceiling = ctx.createWaveShaper();
  ceiling.curve = CEILING_CURVE;
  merge.connect(master).connect(limiter).connect(ceiling).connect(ctx.destination);

  const freq = ctx.createAnalyser();
  freq.fftSize = 2048;
  freq.smoothingTimeConstant = 0.6;
  const splitter = ctx.createChannelSplitter(2);
  const leftLevel = ctx.createAnalyser();
  const rightLevel = ctx.createAnalyser();
  leftLevel.fftSize = rightLevel.fftSize = 2048;
  ceiling.connect(freq);
  ceiling.connect(splitter);
  splitter.connect(leftLevel, 0);
  splitter.connect(rightLevel, 1);

  return {
    ctx,
    mix,
    sleep,
    eqIn,
    eqOut,
    eq: [],
    mono,
    balance: { left, right },
    master,
    limiter,
    ceiling,
    analysers: { freq, left: leftLevel, right: rightLevel },
  };
}

const dbGain = (db: number): number => 10 ** (db / 20);

/**
 * The EQ (phase-4 §4.3): the preamp on eqIn, then one BiquadFilterNode per filter; null is off.
 * The same filter types in the same order are ramped in place, so dragging a band never clicks;
 * anything else rebuilds the chain.
 */
export function setEq(g: Graph, eq: Eq | null): void {
  const filters = eq?.filters ?? [];
  const now = g.ctx.currentTime;
  const preamp = dbGain(eq?.preampDb ?? 0);
  const same = filters.length === g.eq.length && filters.every((f, i) => g.eq[i]?.type === f.type);
  if (!same) {
    // New filters sound at once, so the preamp must too: a ramp would let a boost through.
    g.eqIn.gain.cancelScheduledValues(now);
    g.eqIn.gain.setValueAtTime(preamp, now);
    g.eqIn.disconnect();
    for (const n of g.eq) n.disconnect();
    g.eq = filters.map((f) => {
      const n = g.ctx.createBiquadFilter();
      n.type = f.type;
      n.frequency.value = f.freq;
      n.gain.value = f.gain;
      n.Q.value = f.q;
      return n;
    });
    let at: AudioNode = g.eqIn;
    for (const n of g.eq) at = at.connect(n);
    at.connect(g.eqOut);
    return;
  }
  g.eqIn.gain.setTargetAtTime(preamp, now, RAMP_SECONDS);
  filters.forEach((f, i) => {
    const n = g.eq[i];
    if (!n) return;
    n.frequency.setTargetAtTime(f.freq, now, RAMP_SECONDS);
    n.gain.setTargetAtTime(f.gain, now, RAMP_SECONDS);
    n.Q.setTargetAtTime(f.q, now, RAMP_SECONDS);
  });
}

/**
 * Balance −1 (left only) … 1 (right only) turns the other side down; the near side keeps its
 * level (ADR-244). Mono averages the channels and plays the result on both.
 */
export function setBalance(g: Graph, balance: number, mono: boolean): void {
  const now = g.ctx.currentTime;
  g.balance.left.gain.setTargetAtTime(Math.min(1, 1 - balance), now, RAMP_SECONDS);
  g.balance.right.gain.setTargetAtTime(Math.min(1, 1 + balance), now, RAMP_SECONDS);
  g.mono.channelCount = 1;
  g.mono.channelCountMode = mono ? 'explicit' : 'max';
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
