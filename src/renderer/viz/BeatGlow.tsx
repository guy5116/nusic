// The beat glow (phase-7 §7.5, ADR-504): an accent glow behind the play button that follows the
// music's low frequencies. Opt-in (`appearance.beatGlow`) and off with reduced motion. It listens
// to the engine's visualizer frames (7.2) only while it is on, a song plays and it can be seen, and
// takes a new level at most 3 times a second, gliding to it over --dur-beat on the compositor, so
// its light never turns around faster than that (security.md §8).
import { useEffect, useRef } from 'react';
import { usePlayer } from '../stores/player';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { BEAT_PERIOD_MS, BeatMeter, glowOf, paced } from './beat';
import { latest, subscribe } from './feed';
import { useFullMotion, type VisualizerPlace } from './Visualizer';
import styles from './BeatGlow.module.css';

/**
 * Tests only (`nusicVizDebug.beatUnpaced`, non-release builds): a new level every frame with no
 * glide, to show the flash test catches a glow without its pace.
 */
export const beatDebug = { unpaced: false };

/** `hidden`: where it stands is faded out (Stage's idle chrome). */
export function BeatGlow({
  place,
  hidden = false,
}: {
  place: VisualizerPlace;
  hidden?: boolean;
}): React.JSX.Element | null {
  const on = useSetting('appearance.beatGlow');
  const full = useFullMotion();
  const playing = usePlayer((s) => s.deck.playing);
  // Stage covers the bar's, as it does the bar's visualizer.
  const covered = useUi((s) => place === 'bar' && s.stage);
  if (!on || !full) return null;
  return <Glow live={playing && !covered && !hidden} />;
}

function Glow({ live }: { live: boolean }): React.JSX.Element {
  const ref = useRef<HTMLSpanElement>(null);
  const liveRef = useRef(live);
  const sync = useRef<() => void>(() => undefined);
  useEffect(() => {
    liveRef.current = live;
    sync.current();
  }, [live]);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const unpaced = beatDebug.unpaced;
    if (unpaced) el.style.transition = 'none';
    const meter = new BeatMeter();
    // Every level goes through the pace, the fade to nothing when it stops included.
    const write = paced(unpaced ? 0 : BEAT_PERIOD_MS, () => {
      el.style.opacity = String(glowOf(meter.take()));
    });
    let unsubscribe: (() => void) | null = null;
    let onScreen = true;
    const frame = (): void => {
      const f = latest()?.frame;
      if (!f) return;
      if (unpaced) meter.take();
      meter.add(f.freq, f.rate);
      write.poke();
    };
    sync.current = () => {
      if (liveRef.current && onScreen && !document.hidden) {
        unsubscribe ??= subscribe(frame);
        return;
      }
      if (!unsubscribe) return;
      unsubscribe();
      unsubscribe = null;
      meter.take();
      write.poke();
    };
    const visibility = (): void => {
      sync.current();
    };
    const seen = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
      sync.current();
    });
    seen.observe(el);
    document.addEventListener('visibilitychange', visibility);
    sync.current();
    return () => {
      sync.current = () => undefined;
      unsubscribe?.();
      write.cancel();
      seen.disconnect();
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);
  return <span ref={ref} className={styles.glow} data-ui="beat-glow" aria-hidden />;
}
