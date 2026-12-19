// Now-playing skins (phase-7 §7.4, ADR-490): what holds the playing song's cover in Stage view and
// the now-playing bar. CSS only: what turns is a compositor animation that runs only while the
// song plays and the page is visible, and never with reduced motion (ADR-491). Progress (the
// tonearm, the tape on each reel, the counter, the ring) follows the deck's reports.
import { useSyncExternalStore, type CSSProperties } from 'react';
import type { ArtSize } from '../../shared/covers';
import type { SKINS } from '../../shared/layout';
import { usePlayer } from '../stores/player';
import { useSetting } from '../stores/settings';
import { Art } from '../ui/Art';
import { ClassicSkin } from './ClassicSkin';
import styles from './Skin.module.css';

type SkinId = (typeof SKINS)[number];

const onVisibility = (changed: () => void): (() => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => {
    document.removeEventListener('visibilitychange', changed);
  };
};
const visible = (): boolean => document.visibilityState === 'visible';

/**
 * The cover (`hash`, null for none) as the chosen skin shows it, at `size` from the pipeline.
 * `interactive`: the Classic skin's controls work (Stage view, ADR-494).
 */
export function Skin({
  hash,
  size,
  interactive = false,
}: {
  hash: string | null;
  size: ArtSize;
  interactive?: boolean;
}): React.JSX.Element {
  const skin = useSetting('appearance.skin');
  const classic = useSetting('appearance.classicSkin');
  if (skin === 'classic' && classic !== null)
    return (
      <ClassicSkin key={classic} id={classic} hash={hash} size={size} interactive={interactive} />
    );
  if (skin === 'cover' || skin === 'classic') return <Art hash={hash} size={size} />;
  return <Media skin={skin} hash={hash} size={size} />;
}

function Media({
  skin,
  hash,
  size,
}: {
  skin: Exclude<SkinId, 'cover' | 'classic'>;
  hash: string | null;
  size: ArtSize;
}): React.JSX.Element {
  const loaded = usePlayer((s) => s.queue.current !== null);
  const playing = usePlayer((s) => s.deck.playing);
  const seconds = usePlayer((s) => Math.floor(s.deck.position));
  const progress = usePlayer(({ deck }) =>
    deck.duration > 0 ? Math.min(Math.max(deck.position / deck.duration, 0), 1) : 0,
  );
  const shown = useSyncExternalStore(onVisibility, visible);
  const label = <Art hash={hash} size={size} className={styles.label ?? ''} />;
  return (
    <div
      className={styles.skin}
      data-ui="skin"
      data-skin={skin}
      data-state={!loaded ? 'idle' : playing && shown ? 'playing' : 'paused'}
      style={{ '--progress': progress } as CSSProperties}
      aria-hidden
    >
      {skin === 'vinyl' && (
        <>
          <div className={styles.record} data-ui="skin-record">
            <span className={styles.sheen} />
            <div className={`${styles.labelTurn} ${styles.spin}`}>{label}</div>
            <span className={styles.spindle} />
          </div>
          <span className={styles.pivot} />
          <div className={styles.arm} data-ui="skin-arm">
            <span className={styles.weight} />
            <span className={styles.rod} />
            <span className={styles.head} />
          </div>
        </>
      )}
      {skin === 'cassette' && (
        <>
          <div className={styles.cassette} data-ui="skin-cassette">
            {label}
            <div className={styles.window}>
              {(['left', 'right'] as const).map((side) => (
                <span key={side} className={styles.reel} data-ui="skin-reel" data-side={side}>
                  <span className={styles.pack} />
                  <span className={`${styles.hub} ${styles.spin}`} />
                </span>
              ))}
            </div>
          </div>
          <span className={styles.counter} data-ui="skin-counter">
            {String(seconds % 1000).padStart(3, '0')}
          </span>
        </>
      )}
      {skin === 'cd' && (
        <div className={styles.cd} data-ui="skin-cd">
          <div className={styles.disc}>
            <div className={`${styles.face} ${styles.spin}`}>{label}</div>
            <span className={styles.sheen} />
          </div>
        </div>
      )}
      {skin === 'minimal' && (
        <>
          <span className={styles.ring} data-ui="skin-ring" />
          {label}
        </>
      )}
    </div>
  );
}
