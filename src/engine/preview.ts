// The preview deck (architecture.md §7): Find music's clips (phase-2 §2.6, ADR-143). Its own
// <audio> element, never in the queue. It joins the graph after the decks' mix, so ducking the
// mix lowers whatever is playing while the clip plays; the EQ, volume and limiter still apply.
import type { Graph } from './graph';

/** How far the decks go down under a preview: −14 dB. */
const DUCK = 0.2;
const RAMP_SECONDS = 0.08;

export interface PreviewDeck {
  readonly element: HTMLAudioElement;
  /** Plays a `nusic-media://preview/…` clip from its start, or stops (null). */
  load(url: string | null): void;
}

export function createPreviewDeck(
  ctx: AudioContext,
  graph: Graph,
  onPlaying: (playing: boolean, failed: boolean) => void,
): PreviewDeck {
  const element = new Audio();
  // Without this (and CORS on nusic-media) Web Audio hears silence.
  element.crossOrigin = 'anonymous';
  ctx.createMediaElementSource(element).connect(graph.eqIn);
  const duck = (on: boolean): void => {
    graph.mix.gain.setTargetAtTime(on ? DUCK : 1, ctx.currentTime, RAMP_SECONDS);
  };
  element.addEventListener('playing', () => {
    duck(true);
    onPlaying(true, false);
  });
  for (const type of ['pause', 'ended', 'error', 'emptied'] as const)
    element.addEventListener(type, () => {
      duck(false);
      onPlaying(false, type === 'error');
    });
  return {
    element,
    load(url) {
      if (url === null) {
        element.pause();
        element.removeAttribute('src');
        element.load();
        return;
      }
      element.src = url;
      void ctx
        .resume()
        .then(() => element.play())
        .catch(() => {
          // A newer load aborted it, or the clip can't play: `error` has said so.
        });
    },
  };
}
