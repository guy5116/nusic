// Webamp's media layer, replaced (ADR-494): it plays nothing. Transport calls become intents for
// the UI, which runs Nusic's commands; time and length are what Nusic reported. While the frame
// applies Nusic's state (`applying`), Webamp's echoes of it are not sent back.
import type Webamp from 'webamp';
import type { FromSkin } from '../shared/skin-frame';

type Media = InstanceType<
  NonNullable<ConstructorParameters<typeof Webamp>[0]['__customMediaClass']>
>;

/** The hidden playlist entry after the current song: Webamp's next track (ADR-494). */
export const NEXT_URL = 'nusic:next';
export const CURRENT_URL = 'nusic:current';

export interface Bridge {
  /** True while Nusic's state is being applied. */
  applying(): boolean;
  say(m: FromSkin): void;
}

// Webamp constructs the class itself, so the frame hands it the bridge first.
let bridge: Bridge = { applying: () => true, say: () => undefined };
export function bridgeMedia(b: Bridge): void {
  bridge = b;
}
const send = (m: FromSkin): void => {
  if (!bridge.applying()) bridge.say(m);
};

export class NusicMedia implements Media {
  /** Seconds, as Nusic reported. */
  elapsed = 0;
  length = 0;
  private readonly listeners = new Map<string, (() => void)[]>();
  // Never started and connected to nothing: no output device ever sees it. Webamp's visualizer,
  // its only reader, is kept off (ADR-498).
  private readonly analyser = new OfflineAudioContext(1, 1, 44_100).createAnalyser();

  on(event: string, callback: () => void): void {
    this.listeners.set(event, [...(this.listeners.get(event) ?? []), callback]);
  }
  emit(event: 'timeupdate' | 'fileLoaded'): void {
    for (const cb of this.listeners.get(event) ?? []) cb();
  }
  timeElapsed(): number {
    return this.elapsed;
  }
  duration(): number {
    return this.length;
  }
  play(): Promise<void> {
    send({ type: 'play' });
    return Promise.resolve();
  }
  pause(): void {
    send({ type: 'pause' });
  }
  stop(): void {
    send({ type: 'stop' });
  }
  seekToPercentComplete(percent: number): void {
    send({ type: 'seek', to: Math.min(Math.max((percent / 100) * this.length, 0), 86_400) });
  }
  /** 0–100. */
  setVolume(volume: number): void {
    send({ type: 'volume', to: Math.min(Math.max(volume / 100, 0), 1) });
  }
  loadFromUrl(url: string): Promise<void> {
    if (url === NEXT_URL) send({ type: 'next' });
    return Promise.resolve();
  }
  getAnalyser(): AnalyserNode {
    return this.analyser;
  }
  // Balance, preamp and EQ are Nusic's own (Sound settings); Webamp's are inert.
  setBalance(): void {}
  setPreamp(): void {}
  setEqBand(): void {}
  disableEq(): void {}
  enableEq(): void {}
  dispose(): void {}
}
