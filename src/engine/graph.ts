// The fixed audio graph (architecture.md §7). Later phases add nodes between the placeholders,
// so decks, EQ and analysers never need re-plumbing.
//
// deck A ─┐
// deck B ─┼─► mix ─► normalization ─► EQ chain ─► balance ─► master ─► limiter ─► destination
// preview ┘                                                              └─► analysers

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
