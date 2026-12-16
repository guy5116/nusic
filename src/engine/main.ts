// The hidden engine window owns all audio (ADR-001). Main owns the queue and says what to load
// (`player.load`); the engine owns the live deck and reports it: to the UI over the MessagePort,
// to main over IPC on changes and every 5 s (ADR-040).
import type { CommandArgs } from '../shared/commands';
import { APP_NAME } from '../shared/constants';
import { PORT_MESSAGE_TYPE, type FromEngine } from '../shared/engine-protocol';
import { volumeGain, type DeckReport, type DeckState } from '../shared/player';
import { MediaElementDeck } from './deck';
import { createGraph, peakLevel } from './graph';
import { createAnchor, reportActions, showPlayback, showTrack } from './media-session';
import { createPreviewDeck } from './preview';

// OS media shells show the page title until the first metadata (ADR-007).
document.title = APP_NAME;

/** Volume changes ramp with this time constant so no step is an instant jump (§7). */
const RAMP_SECONDS = 0.015;
/** The UI gets position at most this often; discrete changes go out at once. */
const POSITION_POST_MS = 200;
const REPORT_EVERY_MS = 5_000;

const ctx = new AudioContext({ latencyHint: 'playback' });
const graph = createGraph(ctx);
const deck = new MediaElementDeck(ctx);
deck.output.connect(graph.mix);
const anchor = createAnchor(ctx, graph.mix);
reportActions((a) => void window.nusic.player.mediaAction(a));

let seq = 0;
let volume = 1;
let muted = false;
let cap = 1;

function state(): DeckState {
  return {
    trackId: deck.trackId,
    playing: deck.playing,
    position: deck.position,
    duration: deck.duration,
    volume,
    muted,
    approximate: deck.approximate,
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

async function play(): Promise<void> {
  if (ctx.state !== 'running') await ctx.resume();
  try {
    await deck.play();
  } catch (e) {
    // A newer load aborting this play() is expected; a failed load has already fired `error`.
    if ((e instanceof DOMException && e.name === 'AbortError') || deck.element.error) return;
    failed();
  }
}

/**
 * OS media controls follow the transport, and so does the session anchor (ADR-007): after every
 * load, and on the element's play, pause, seeked and durationchange events.
 */
function syncSession(): void {
  if (deck.playing) anchor.play().catch(() => undefined);
  else anchor.pause();
  showPlayback({
    loaded: deck.trackId !== null,
    playing: deck.playing,
    position: deck.position,
    duration: deck.duration,
    rate: deck.element.playbackRate,
  });
}

/** Unplayable: main counts it and may skip; the element pauses so nothing claims to be playing. */
function failed(): void {
  report('error');
  deck.pause();
  post();
}

const el = deck.element;
for (const type of ['play', 'pause', 'seeked'] as const) {
  el.addEventListener(type, () => {
    post();
    report('state');
    syncSession();
  });
}
el.addEventListener('durationchange', () => {
  post();
  syncSession();
});
el.addEventListener('emptied', () => {
  post();
});
// `play` fires as soon as play() is called, even for a file that will fail to load; `playing`
// only once media data flows, so it is what tells main a track is playable.
el.addEventListener('playing', () => {
  report('started');
});
el.addEventListener('timeupdate', () => {
  post(false);
});
deck.onEnded(() => {
  post();
  report('ended');
});
// MEDIA_ERR_SRC_NOT_SUPPORTED covers formats Chromium cannot decode (4.4 adds a fallback).
el.addEventListener('error', failed);
setInterval(() => {
  if (deck.playing) report('state');
}, REPORT_EVERY_MS);

window.nusic.on('player.load', (p) => {
  seq = p.seq;
  // Metadata goes out before playback starts (ADR-007).
  showTrack(p.trackId === null ? null : p.meta);
  if (p.trackId === null) deck.unload();
  else
    deck.load(p.trackId, {
      startAt: p.position,
      durationMs: p.durationMs,
      approximateSeek: p.approximateSeek,
    });
  if (p.play) void play();
  else deck.pause();
  post();
  syncSession();
});

// Normalization (phase-4 §4.2): the graph's one gain stage after the mix, set for each track
// main loads (ADR-237). The silence offsets in the same message are for 4.1's skip-silence.
window.nusic.on('player.analysis', (p) => {
  graph.normalization.gain.setTargetAtTime(10 ** (p.gainDb / 20), ctx.currentTime, RAMP_SECONDS);
});

window.nusic.on('player.output', (p) => {
  volume = p.volume;
  muted = p.muted;
  cap = p.cap;
  applyOutput();
});

window.nusic.on('settings.changed', ({ id, value }) => {
  if (id !== 'device.volumeCap' || typeof value !== 'number') return;
  cap = value;
  applyOutput();
  reportOutputSoon();
});

// Transport commands; main has already validated the args.
window.nusic.on('commands.run', ({ id, args }) => {
  switch (id) {
    case 'playback.toggle':
      if (deck.playing) deck.pause();
      else void play();
      break;
    case 'playback.play':
      void play();
      break;
    case 'playback.pause':
      deck.pause();
      break;
    case 'playback.stop':
      deck.pause();
      deck.seek(0);
      break;
    case 'player.seek': {
      const a = args as CommandArgs<'player.seek'>;
      deck.seek('to' in a ? a.to : deck.position + a.by);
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
    tap: () => deck.output,
    state: () => ({
      paused: el.paused,
      seeking: el.seeking,
      currentTime: el.currentTime,
      duration: deck.duration,
      elementDuration: el.duration,
      src: el.src,
      trackId: deck.trackId,
      volume,
      muted,
      gain: graph.master.gain.value,
      mix: graph.mix.gain.value,
      preview: { paused: preview.element.paused, src: preview.element.src },
      anchor: { paused: anchor.paused, muted: anchor.muted, loop: anchor.loop, src: anchor.src },
    }),
  };
}
