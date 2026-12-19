// The beat glow's arithmetic (phase-7 §7.5, ADR-504), pure so it is tested without a window: the
// music's low-frequency energy from 7.2's frames, and the pace that keeps its light from turning
// around more than 3 times a second (security.md §8).

/** The glow takes a new level at most this often: 3 times a second. */
export const BEAT_PERIOD_MS = 1000 / 3;
/** The bass: the spectrum up to this frequency (the analyser's lowest bin, DC, left out). */
const LOW_HZ = 150;

/** A frame's low-frequency energy, 0..1: the mean of its bins from the first up to LOW_HZ. */
export function lowEnergy(freq: ArrayLike<number>, rate: number): number {
  const top = Math.max(1, Math.round(LOW_HZ / (rate / 2 / Math.max(1, freq.length))));
  let sum = 0;
  for (let i = 1; i <= top; i++) sum += freq[i] ?? 0;
  return sum / top / 255;
}

/** The glow for an energy: some contrast, as the visualizers' bars have (analysis.ts). */
export const glowOf = (energy: number): number => Math.min(1, Math.max(0, energy)) ** 1.6;

/** The mean energy of the frames since it was last taken: what one glow level stands for. */
export class BeatMeter {
  private sum = 0;
  private count = 0;

  add(freq: ArrayLike<number>, rate: number): void {
    this.sum += lowEnergy(freq, rate);
    this.count += 1;
  }

  /** The mean since the last take (0 with no frames), and a fresh start. */
  take(): number {
    const mean = this.count > 0 ? this.sum / this.count : 0;
    this.sum = 0;
    this.count = 0;
    return mean;
  }
}

/**
 * `run` at most once per `period` ms: `poke()` runs it now if the last run is that long ago,
 * otherwise once when it is. Pokes meanwhile join that one.
 */
export function paced(
  period: number,
  run: () => void,
  now: () => number = () => performance.now(),
): { poke: () => void; cancel: () => void } {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const fire = (): void => {
    timer = undefined;
    last = now();
    run();
  };
  return {
    poke: () => {
      if (timer !== undefined) return;
      const wait = last + period - now();
      if (wait <= 0) fire();
      else timer = setTimeout(fire, wait);
    },
    cancel: () => {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}
