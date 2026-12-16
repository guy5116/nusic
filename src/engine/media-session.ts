// OS media controls through Chromium's MediaSession (ADR-007): Linux MPRIS and Windows SMTC.
// The engine shows what plays and reports actions; main decides what they do.
import { artUrl } from '../shared/covers';
import type { MediaAction, TrackMeta } from '../shared/player';

const session = navigator.mediaSession;

/** Artwork thumbnail edge: small keeps the data: URL cheap (ADR-007 asks for ≤ 512 px). */
const ART_SIZE = 256;

const ACTIONS = [
  'play',
  'pause',
  'stop',
  'previoustrack',
  'nexttrack',
  'seekto',
  'seekforward',
  'seekbackward',
] as const;

/** Handlers only report the action; main dispatches it as `mpris` or `smtc`. */
export function reportActions(report: (a: MediaAction) => void): void {
  for (const action of ACTIONS) {
    session.setActionHandler(action, (d) => {
      if (action !== 'seekto') report({ action });
      else if (d.seekTime !== undefined) report({ action, seekTime: d.seekTime });
    });
  }
}

let shown: TrackMeta | null = null;
let art: { hash: string; url: string } | null = null;

/**
 * Metadata at once, artwork as soon as its thumbnail is read. Chromium takes artwork only from a
 * data: URL (blob: and custom schemes are dropped), so the engine reads its own
 * nusic-media:// thumbnail: Nusic's bytes, decoded by Chromium in this sandboxed renderer.
 */
export function showTrack(meta: TrackMeta | null): void {
  shown = meta;
  if (!meta) {
    session.metadata = null;
    return;
  }
  const ready = meta.art !== null && art?.hash === meta.art ? art.url : null;
  session.metadata = metadata(meta, ready);
  if (meta.art === null || ready !== null) return;
  const hash = meta.art;
  dataUrl(artUrl(hash, ART_SIZE)).then(
    (url) => {
      art = { hash, url };
      if (shown === meta) session.metadata = metadata(meta, url);
    },
    // No thumbnail (deleted since): the OS shows its placeholder.
    () => undefined,
  );
}

function metadata(m: TrackMeta, artwork: string | null): MediaMetadata {
  return new MediaMetadata({
    title: m.title,
    artist: m.artist,
    album: m.album,
    artwork: artwork
      ? [{ src: artwork, sizes: `${ART_SIZE}x${ART_SIZE}`, type: 'image/webp' }]
      : [],
  });
}

async function dataUrl(url: string): Promise<string> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`art ${String(res.status)}`);
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      resolve(reader.result as string);
    };
    reader.onerror = () => {
      reject(new Error('art unreadable'));
    };
    reader.readAsDataURL(blob);
  });
}

/** Play state and position; the duration is the library's (ADR-018). */
export function showPlayback(s: {
  loaded: boolean;
  playing: boolean;
  position: number;
  duration: number;
  rate: number;
}): void {
  session.playbackState = !s.loaded ? 'none' : s.playing ? 'playing' : 'paused';
  if (!s.loaded || s.duration <= 0) session.setPositionState();
  else
    session.setPositionState({
      duration: s.duration,
      position: Math.min(s.position, s.duration),
      playbackRate: s.rate,
    });
}

/**
 * The session anchor (ADR-007): one never-muted <audio> looping silence, routed into the graph and
 * playing with the transport. Chromium drops a paused session whose only audio was an
 * AudioBufferSourceNode (gapless, 4.1); the anchor keeps it Paused and controllable.
 */
export function createAnchor(ctx: AudioContext, into: AudioNode): HTMLAudioElement {
  const el = new Audio(URL.createObjectURL(new Blob([silentWav()], { type: 'audio/wav' })));
  el.loop = true;
  ctx.createMediaElementSource(el).connect(into);
  return el;
}

/** One second of 8 kHz mono 16-bit PCM silence. */
export function silentWav(rate = 8000): ArrayBuffer {
  const bytes = rate * 2;
  const b = new ArrayBuffer(44 + bytes);
  const v = new DataView(b);
  const ascii = (at: number, s: string): void => {
    for (let i = 0; i < s.length; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  ascii(0, 'RIFF');
  v.setUint32(4, 36 + bytes, true);
  ascii(8, 'WAVEfmt ');
  v.setUint32(16, 16, true); // fmt chunk size
  v.setUint16(20, 1, true); // PCM
  v.setUint16(22, 1, true); // mono
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true); // byte rate
  v.setUint16(32, 2, true); // block align
  v.setUint16(34, 16, true); // bits per sample
  ascii(36, 'data');
  v.setUint32(40, bytes, true);
  return b;
}
