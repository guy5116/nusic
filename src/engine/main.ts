// The hidden engine window owns all audio (ADR-001). Main owns the queue and says what to load
// (`player.load`) and what follows (`player.next`); the engine owns the live decks, joins tracks
// by itself (transport.ts) and reports: to the UI over the MessagePort, to main over IPC on
// changes and every 5 s (ADR-040, ADR-220).
import type { CommandArgs } from '../shared/commands';
import { APP_NAME } from '../shared/constants';
import { portPeer, ToEngineSchema, VIZ_BINS, type FromEngine } from '../shared/engine-protocol';
import { DEVICES_MAX, type OutputApply } from '../shared/output';
import { volumeGain, type DeckReport, type DeckState } from '../shared/player';
import { BufferDeck, MediaElementDeck, trackUrl } from './deck';
import { createGraph, peakLevel, setBalance, setEq, Tap } from './graph';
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

// The output device main chose is in the page URL, so the context starts on it: never a no-op
// `setSinkId('')` before a real id, which played silence on Chromium 156 (ADR-011, ADR-243).
const startSink = new URLSearchParams(location.search).get('sink') ?? '';
const ctx = new AudioContext({
  latencyHint: 'playback',
  ...(startSink === '' ? {} : { sinkId: startSink }),
});
const graph = createGraph(ctx);
const transport = new Transport(ctx, graph.mix, {
  changed: () => {
    post();
    report('state');
    syncSession();
    syncSleep();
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
    syncSleep();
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
    speed: transport.rate,
    loop: transport.loop,
  };
}

// The UI and the mini player: over a port each, throttled for position.
const peers = new Map<string, MessagePort>();
function send(m: FromEngine): void {
  for (const p of peers.values()) p.postMessage(m);
}
// Find music's clips (ADR-143): the UI hears when one plays and stops.
const preview = createPreviewDeck(ctx, graph, (playing, failed) => {
  send({ type: 'preview', playing, failed });
  syncSleep();
});

/**
 * With `playback.keepEngineAwake` off, the context sleeps once nothing has sounded for this long,
 * so its audio thread and the system's audio stream stop (ADR-564). Every play resumes it first
 * (`Transport.play`, the preview deck).
 */
const SLEEP_AFTER_MS = 5_000;
let keepAwake = true;
let slept = false;
let sleepAt: ReturnType<typeof setTimeout> | undefined;
/** The sleep timer's fade (`sleepFade`). */
let sleepTimer: ReturnType<typeof setTimeout> | undefined;
// Not mid sleep-timer fade either: its ramp runs on the context's clock, which a sleep would stop.
const silent = (): boolean =>
  !transport.playing && preview.element.paused && sleepTimer === undefined;
function syncSleep(): void {
  clearTimeout(sleepAt);
  if (keepAwake) {
    // Only a context this put to sleep: one the platform started suspended stays as it was.
    if (slept) void ctx.resume();
    slept = false;
    return;
  }
  if (!silent()) return;
  sleepAt = setTimeout(() => {
    if (keepAwake || !silent()) return;
    slept = true;
    void ctx.suspend();
  }, SLEEP_AFTER_MS);
}
void window.nusic.settings.getAll({}).then((r) => {
  if (r.ok && r.value['playback.keepEngineAwake'] === false) keepAwake = false;
  syncSleep();
});
window.nusic.on('preview.load', ({ url }) => {
  preview.load(url);
});
let lastPost = 0;
function post(force = true): void {
  const now = performance.now();
  if (!force && now - lastPost < POSITION_POST_MS) return;
  lastPost = now;
  send({ type: 'state', state: state() });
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
  syncSleep();
}

setInterval(() => {
  if (transport.playing) report('state');
}, REPORT_EVERY_MS);
// Position for the UI; a BufferDeck has no timeupdate events.
setInterval(() => {
  if (transport.playing) post(false);
}, POSITION_POST_MS);

/**
 * The sleep timer ran out (phase-4 §4.4): the whole mix fades out, then the transport pauses and
 * the mix comes back up for the next play. A transport command, or main (null), calls it off.
 */
function sleepFade(seconds: number | null): void {
  clearTimeout(sleepTimer);
  sleepTimer = undefined;
  const g = graph.sleep.gain;
  const now = ctx.currentTime;
  g.cancelAndHoldAtTime(now);
  if (seconds === null) {
    g.setTargetAtTime(1, now, RAMP_SECONDS);
    return;
  }
  g.linearRampToValueAtTime(0, now + seconds);
  sleepTimer = setTimeout(() => {
    sleepTimer = undefined;
    transport.pause();
    // Back up once the paused deck's last frames have left the graph.
    g.setValueAtTime(1, ctx.currentTime + 0.25);
    syncSleep();
  }, seconds * 1000);
}
window.nusic.on('player.sleep', ({ fade }) => {
  sleepFade(fade);
});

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
          gainDb: p.gainDb,
        };
  transport.load(item, p.position, p.play, p.next);
  post();
  syncSession();
});

window.nusic.on('player.next', (p) => {
  // For a track the engine has already left: stale.
  if (p.trackId !== transport.cur.trackId) return;
  seq = p.seq;
  transport.setGain(p.gainDb);
  transport.setNext(p.next);
});

window.nusic.on('player.output', (p) => {
  volume = p.volume;
  muted = p.muted;
  cap = p.cap;
  transport.capMb = p.bufferCapMb;
  if (p.speed !== undefined) transport.setRate(p.speed);
  applyOutput();
});

// Output devices (phase-4 §4.3): main resolves the user's choice and sends `output.apply`.
// Labels need the `speaker-selection` check (ADR-011).
let listed: string[] | null = null;
async function reportDevices(): Promise<void> {
  const all = await navigator.mediaDevices.enumerateDevices();
  const devices = all
    .filter((d) => d.kind === 'audiooutput')
    .slice(0, DEVICES_MAX)
    .map((d) => ({ id: d.deviceId, label: d.label, group: d.groupId }));
  listed = devices.map((d) => d.id);
  await window.nusic.output.devices({ devices });
}
navigator.mediaDevices.addEventListener('devicechange', () => {
  void reportDevices();
});
void reportDevices();

let applied: OutputApply | null = null;
let sinkSwitch = Promise.resolve();
let sinkSwitches = 0;
/**
 * Where the context plays. One made on a device that isn't connected falls back to the system
 * default by itself, though `ctx.sinkId` names that device until Chromium gets to it (ADR-243).
 */
function actualSink(): string {
  const s = typeof ctx.sinkId === 'string' ? ctx.sinkId : 'none';
  const fellBack = sinkSwitches === 0 && s === startSink && listed?.includes(s) === false;
  return fellBack ? '' : s;
}
window.nusic.on('output.apply', (p) => {
  applied = p;
  setEq(graph, p.eq);
  setBalance(graph, p.balance, p.mono);
  // One switch at a time, each to the latest sink, and only when the context is somewhere else:
  // a sink it already has would be a no-op setSinkId (ADR-011).
  sinkSwitch = sinkSwitch.then(async () => {
    const want = applied?.sinkId ?? '';
    // Nothing to switch to before the engine has listed its devices (main resolves again once it
    // has), or to a device it doesn't list.
    if (listed === null || (want !== '' && !listed.includes(want))) return;
    if (actualSink() === want) return;
    sinkSwitches += 1;
    await ctx.setSinkId(want).catch((e: unknown) => {
      // Gone between the list and the switch: the next `devicechange` resolves again.
      console.error('[engine] output device switch failed', e);
    });
  });
});

window.nusic.on('settings.changed', ({ id, value }) => {
  if (id === 'playback.keepEngineAwake') {
    keepAwake = value !== false;
    syncSleep();
  }
  if (typeof value !== 'number') return;
  if (id === 'playback.bufferCapMb') transport.capMb = value;
  if (id !== 'device.volumeCap') return;
  cap = value;
  applyOutput();
  reportOutputSoon();
});

// Transport commands; main has already validated the args. Each calls off a sleep fade.
window.nusic.on('commands.run', ({ id, args }) => {
  if (sleepTimer !== undefined) sleepFade(null);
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
    case 'player.speed':
      transport.setRate((args as CommandArgs<'player.speed'>).rate);
      break;
    case 'player.abLoop':
      transport.abLoop();
      break;
  }
});

// Visualizer frames (architecture.md §7, ADR-471): at most 60 a second while a peer is subscribed,
// none without one, and none while paused once the mix has gone silent.
const VIZ_FRAME_MS = 17;
const vizPeers = new Set<string>();
let vizTimer: ReturnType<typeof setInterval> | undefined;
let vizPosted = 0;
let vizSilent = false;
const vizScratch = new Uint8Array(new ArrayBuffer(graph.analysers.left.fftSize));
/** The channel's latest VIZ_BINS samples (the analyser holds more). */
function latest(analyser: AnalyserNode): Uint8Array<ArrayBuffer> {
  analyser.getByteTimeDomainData(vizScratch);
  return vizScratch.slice(vizScratch.length - VIZ_BINS);
}
function postViz(): void {
  const freq = new Uint8Array(VIZ_BINS);
  graph.analysers.freq.getByteFrequencyData(freq);
  const silent = freq.every((v) => v === 0);
  if (silent && vizSilent && !transport.playing) return;
  vizSilent = silent;
  const frame: FromEngine = {
    type: 'viz',
    t: performance.timeOrigin + performance.now(),
    rate: ctx.sampleRate,
    freq,
    timeL: latest(graph.analysers.left),
    timeR: latest(graph.analysers.right),
  };
  for (const peer of vizPeers) peers.get(peer)?.postMessage(frame);
  vizPosted += 1;
}
function syncViz(): void {
  if (vizPeers.size > 0 && vizTimer === undefined) {
    vizSilent = false;
    vizTimer = setInterval(postViz, VIZ_FRAME_MS);
  } else if (vizPeers.size === 0 && vizTimer !== undefined) {
    clearInterval(vizTimer);
    vizTimer = undefined;
  }
}

window.addEventListener('message', (e: MessageEvent<unknown>) => {
  const peer = e.source === window ? portPeer(e.data) : null;
  const port = e.ports[0];
  if (peer === null || !port) return;
  // A reloaded or reopened window brings a new port; the old one goes, with its subscription.
  peers.get(peer)?.close();
  peers.set(peer, port);
  vizPeers.delete(peer);
  syncViz();
  port.onmessage = (m: MessageEvent<unknown>) => {
    const msg = ToEngineSchema.safeParse(m.data);
    if (!msg.success) return;
    if (msg.data.type === 'viz.subscribe') vizPeers.add(peer);
    else vizPeers.delete(peer);
    syncViz();
  };
  post();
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
        speed: transport.rate,
        elementRate: el?.playbackRate ?? NaN,
        loop: transport.loop,
        sleepGain: graph.sleep.gain.value,
        output: {
          sinkId: actualSink(),
          applied,
          switches: sinkSwitches,
        },
        viz: { peers: [...vizPeers], posted: vizPosted },
        context: ctx.state,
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
    renderOutput: async (o) => {
      const n = o.rate * 2;
      const off = new OfflineAudioContext(2, n, o.rate);
      const g = createGraph(off);
      if (o.ceiling === false) {
        g.limiter.disconnect();
        g.ceiling.disconnect();
        g.limiter.connect(off.destination);
      }
      setEq(g, o.eq);
      setBalance(g, o.balance, o.mono);
      const input = off.createBuffer(o.input === 'stereo' ? 2 : 1, n, o.rate);
      let seed = 1;
      const noise = (): number => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1;
      for (let c = 0; c < input.numberOfChannels; c++) {
        const d = input.getChannelData(c);
        for (let i = 0; i < n; i++)
          d[i] = o.amp * (o.freq === 0 ? noise() : Math.sin((2 * Math.PI * o.freq * i) / o.rate));
      }
      const src = off.createBufferSource();
      src.buffer = input;
      // A left-only stereo signal: a merger leaves the right side silent.
      if (o.input === 'left') src.connect(off.createChannelMerger(2), 0, 0).connect(g.mix);
      else src.connect(g.mix);
      src.start();
      const out = await off.startRendering();
      const peak: number[] = [];
      const rms: number[] = [];
      for (let c = 0; c < 2; c++) {
        const d = out.getChannelData(c);
        let p = 0;
        let sum = 0;
        for (let i = 0; i < n; i++) {
          p = Math.max(p, Math.abs(d[i] ?? 0));
          if (i >= n / 2) sum += (d[i] ?? 0) ** 2;
        }
        peak.push(p);
        rms.push(Math.sqrt(sum / (n / 2)));
      }
      return { peak, rms };
    },
  };
}
