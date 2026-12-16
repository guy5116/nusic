// The hidden engine window owns all audio (ADR-001). Main owns the queue and says what to load
// (`player.load`) and what follows (`player.next`); the engine owns the live decks, joins tracks
// by itself (transport.ts) and reports: to the UI over the MessagePort, to main over IPC on
// changes and every 5 s (ADR-040, ADR-220).
import type { CommandArgs } from '../shared/commands';
import { APP_NAME } from '../shared/constants';
import { PORT_MESSAGE_TYPE, type FromEngine } from '../shared/engine-protocol';
import { volumeGain, type DeckReport, type DeckState } from '../shared/player';
import { BufferDeck, MediaElementDeck, trackUrl } from './deck';
import { createGraph, peakLevel, Tap } from './graph';
import { createAnchor, reportActions, showPlayback, showTrack } from './media-session';
import { createPreviewDeck } from './preview';
import tapModule from './tap.worklet?worker&url';
import { queueAfter, Transport } from './transport';

// OS media shells show the page title until the first metadata (ADR-007).
document.title = APP_NAME;

/** Volume changes ramp with this time constant so no step is an instant jump (§7). */
const RAMP_SECONDS = 0.015;
/** The UI gets position at most this often; discrete changes go out at once. */
const POSITION_POST_MS = 200;
const REPORT_EVERY_MS = 5_000;

const ctx = new AudioContext({ latencyHint: 'playback' });
const graph = createGraph(ctx);
const transport = new Transport(ctx, graph.mix, {
  changed: () => {
    post();
    report('state');
    syncSession();
  },
  started: () => {
    report('started');
  },
  advanced: () => {
    showTrack(transport.item?.meta ?? null);
    report('advanced');
    // Main counts the advance as a new seq too (ADR-220), before `player.next` confirms it.
    seq += 1;
    post();
    syncSession();
  },
  ended: () => {
    post();
    report('ended');
  },
  failed,
});
const anchor = createAnchor(ctx, graph.mix);
reportActions((a) => void window.nusic.player.mediaAction(a));
// The tap arrives a moment after startup; the handoff waits for it (ADR-221).
const tapReady = Tap.attach(ctx, graph.mix, tapModule).then((tap) => (transport.tap = tap));
// Without the tap every gapless join falls back to a crossfade: say why.
tapReady.catch((e: unknown) => {
  console.error('[engine] tap worklet failed to load', e);
});

let seq = 0;
let volume = 1;
let muted = false;
let cap = 1;
let lastLoad: { ctx: number; wall: number } | null = null;

function state(): DeckState {
  const d = transport.cur;
  return {
    trackId: d.trackId,
    playing: d.playing,
    position: d.position,
    duration: d.duration,
    volume,
    muted,
    approximate: d.approximate,
  };
}

// UI: over the port, throttled for position.
let ui: MessagePort | undefined;
// Find music's clips (ADR-143): the UI hears when one plays and stops.
const preview = createPreviewDeck(ctx, graph, (playing, failed) => {
  ui?.postMessage({ type: 'preview', playing, failed } satisfies FromEngine);
});
window.nusic.on('preview.load', ({ url }) => {
  preview.load(url);
});
let lastPost = 0;
function post(force = true): void {
  const now = performance.now();
  if (!force && now - lastPost < POSITION_POST_MS) return;
  lastPost = now;
  ui?.postMessage({ type: 'state', state: state() } satisfies FromEngine);
}

// Main: over IPC, on changes.
function report(event: DeckReport['event']): void {
  void window.nusic.player.report({ event, seq, state: state() });
}
let outputTimer: ReturnType<typeof setTimeout> | undefined;
function reportOutputSoon(): void {
  clearTimeout(outputTimer);
  outputTimer = setTimeout(() => {
    report('state');
  }, 500);
}

function applyOutput(): void {
  volume = Math.min(Math.max(0, volume), cap);
  graph.master.gain.setTargetAtTime(muted ? 0 : volumeGain(volume), ctx.currentTime, RAMP_SECONDS);
  post();
}

/**
 * OS media controls follow the transport, and so does the session anchor (ADR-007): it keeps
 * the session alive while only a BufferDeck sounds.
 */
function syncSession(): void {
  const d = transport.cur;
  if (d.playing) anchor.play().catch(() => undefined);
  else anchor.pause();
  showPlayback({
    loaded: d.trackId !== null,
    playing: d.playing,
    position: d.position,
    duration: d.duration,
    rate: d instanceof MediaElementDeck ? d.element.playbackRate : 1,
  });
}

/** Unplayable: main counts it and may skip; the deck pauses so nothing claims to be playing. */
function failed(): void {
  report('error');
  transport.cur.pause();
  post();
}

setInterval(() => {
  if (transport.playing) report('state');
}, REPORT_EVERY_MS);
// Position for the UI; a BufferDeck has no timeupdate events.
setInterval(() => {
  if (transport.playing) post(false);
}, POSITION_POST_MS);

window.nusic.on('player.load', (p) => {
  lastLoad = { ctx: ctx.currentTime, wall: performance.timeOrigin + performance.now() };
  seq = p.seq;
  // Metadata goes out before playback starts (ADR-007).
  showTrack(p.trackId === null ? null : p.meta);
  const item =
    p.trackId === null
      ? null
      : {
          trackId: p.trackId,
          durationMs: p.durationMs,
          approximateSeek: p.approximateSeek,
          meta: p.meta,
        };
  transport.load(item, p.position, p.play, p.next);
  post();
  syncSession();
});

// Normalization (phase-4 §4.2): the graph's one gain stage after the mix, set for each track
// main loads (ADR-237). The silence offsets in the same message are for 4.1's skip-silence.
window.nusic.on('player.analysis', (p) => {
  graph.normalization.gain.setTargetAtTime(10 ** (p.gainDb / 20), ctx.currentTime, RAMP_SECONDS);
});

window.nusic.on('player.next', (p) => {
  // For a track the engine has already left: stale.
  if (p.trackId !== transport.cur.trackId) return;
  seq = p.seq;
  transport.setNext(p.next);
});

window.nusic.on('player.output', (p) => {
  volume = p.volume;
  muted = p.muted;
  cap = p.cap;
  transport.capMb = p.bufferCapMb;
  applyOutput();
});

window.nusic.on('settings.changed', ({ id, value }) => {
  if (typeof value !== 'number') return;
  if (id === 'playback.bufferCapMb') transport.capMb = value;
  if (id !== 'device.volumeCap') return;
  cap = value;
  applyOutput();
  reportOutputSoon();
});

// Transport commands; main has already validated the args.
window.nusic.on('commands.run', ({ id, args }) => {
  switch (id) {
    case 'playback.toggle':
      if (transport.playing) transport.pause();
      else void transport.play();
      break;
    case 'playback.play':
      void transport.play();
      break;
    case 'playback.pause':
      transport.pause();
      break;
    case 'playback.stop':
      transport.pause();
      transport.seek(0);
      break;
    case 'player.seek': {
      const a = args as CommandArgs<'player.seek'>;
      transport.seek('to' in a ? a.to : transport.cur.position + a.by);
      break;
    }
    case 'player.volume': {
      const a = args as CommandArgs<'player.volume'>;
      volume = 'to' in a ? a.to : volume + a.by;
      applyOutput();
      reportOutputSoon();
      break;
    }
    case 'player.toggleMute':
      muted = !muted;
      applyOutput();
      reportOutputSoon();
      break;
  }
});

window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || e.data !== PORT_MESSAGE_TYPE) return;
  const port = e.ports[0];
  if (!port) return;
  ui?.close();
  ui = port;
  post();
  // Visualizer subscriptions (ToEngine messages) are handled from Phase 7.
});

// Test hooks: compiled out of release builds.
if (__NUSIC_FLAVOR__ !== 'release') {
  window.nusicEngineDebug = {
    level: () => peakLevel(graph.analysers.left),
    tap: () => graph.mix,
    state: () => {
      const d = transport.cur;
      const el = d instanceof MediaElementDeck ? d.element : null;
      return {
        paused: !d.playing,
        seeking: el?.seeking ?? false,
        currentTime: d.position,
        duration: d.duration,
        elementDuration: el?.duration ?? NaN,
        src: el ? el.src : d.trackId === null ? '' : trackUrl(d.trackId),
        trackId: d.trackId,
        volume,
        muted,
        gain: graph.master.gain.value,
        mix: graph.mix.gain.value,
        preview: { paused: preview.element.paused, src: preview.element.src },
        anchor: { paused: anchor.paused, muted: anchor.muted, loop: anchor.loop, src: anchor.src },
        deck: d.kind,
        buffers: transport.held,
        bytes: transport.bytes,
        peakBytes: transport.log.peakBytes,
        handoffs: transport.log.handoffs,
        joins: transport.log.joins,
        sampleRate: ctx.sampleRate,
        lastLoad,
        elementsPlaying: transport.elements.filter((e) => e.playing).length,
      };
    },
    capture: async (frames) => {
      const { start, data } = await (await tapReady).capture(frames);
      return { start, samples: Array.from(data) };
    },
    onset: async (level) => (await tapReady).onset(level),
    renderGapless: async (ids, rate, around) => {
      const decode = async (c: BaseAudioContext, id: number): Promise<AudioBuffer> =>
        c.decodeAudioData(await (await fetch(trackUrl(id))).arrayBuffer());
      const probe = new OfflineAudioContext(2, 1, rate);
      const [a, b] = await Promise.all(ids.map((id) => decode(probe, id)));
      if (!a || !b) throw new Error('two tracks');
      const off = new OfflineAudioContext(2, a.length + b.length + rate, rate);
      const g = createGraph(off);
      const first = new BufferDeck(off, g.mix, ids[0], a);
      const second = new BufferDeck(off, g.mix, ids[1], b);
      void first.play(0, 0);
      const seam = Math.round(queueAfter(first, second) * rate);
      const out = await off.startRendering();
      const ch = out.getChannelData(0).subarray(seam - around.before, seam + around.after);
      return { seam, samples: Array.from(ch), frames: [a.length, b.length] };
    },
  };
}
