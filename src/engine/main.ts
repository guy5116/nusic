// The hidden engine window owns all audio (ADR-001). Milestone 0.2: graph skeleton, one
// element deck, and the commands that prove the engine path. The full engine arrives in 1.4.
import { SCHEME_MEDIA } from '../shared/constants';
import { PORT_MESSAGE_TYPE } from '../shared/engine-protocol';
import { createGraph, peakLevel } from './graph';

const ctx = new AudioContext({ latencyHint: 'playback' });
const graph = createGraph(ctx);

const audio = new Audio();
audio.crossOrigin = 'anonymous'; // without this (and CORS on nusic-media) Web Audio hears silence
audio.preload = 'auto';
ctx.createMediaElementSource(audio).connect(graph.mix);

async function play(): Promise<void> {
  if (ctx.state !== 'running') await ctx.resume();
  await audio.play();
}

window.nusic.on('commands.run', ({ id, args }) => {
  switch (id) {
    case 'playback.toggle':
      if (audio.paused) void play();
      else audio.pause();
      break;
    case 'playback.playTrack': {
      const { trackId } = args as { trackId: number };
      audio.src = `${SCHEME_MEDIA}://track/${String(trackId)}`;
      void play();
      break;
    }
  }
});

const peers = new Map<string, MessagePort>();
window.addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== window || e.data !== PORT_MESSAGE_TYPE) return;
  const port = e.ports[0];
  if (!port) return;
  peers.get('ui')?.close();
  peers.set('ui', port);
  // Visualizer subscriptions (ToEngine messages) are handled from Phase 7.
});

window.nusicEngineDebug = {
  level: () => peakLevel(graph.analysers.left),
  state: () => ({ paused: audio.paused, currentTime: audio.currentTime, src: audio.src }),
};
