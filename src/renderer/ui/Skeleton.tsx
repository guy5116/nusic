// Skeleton loading states (phase-7 §7.5, ADR-503): the shape of what a view is loading, in blocks,
// shown only once the wait is long enough to notice. They hold still: a shimmer would be one more
// thing moving.
import type { CSSProperties } from 'react';
import { t } from '../../shared/i18n';
import styles from './Skeleton.module.css';

const ROWS = 8;
const TILES = 12;

/**
 * `page`: an album, artist or playlist page (art and title over songs); `rows`: a song list;
 * `tiles`: a grid of tiles `size` px wide.
 */
export function Skeleton({
  kind,
  size = 0,
}: {
  kind: 'page' | 'rows' | 'tiles';
  size?: number;
}): React.JSX.Element {
  return (
    <div
      className={styles.skeleton}
      data-ui="skeleton"
      data-state={kind}
      role="status"
      style={kind === 'tiles' ? ({ '--tile': `${String(size)}px` } as CSSProperties) : undefined}
    >
      <span className={styles.srOnly}>{t('browse.loading')}</span>
      {kind === 'page' && (
        <div className={styles.hero}>
          <div className={styles.art} />
          <div className={styles.lines}>
            <span className={styles.kicker} />
            <span className={styles.title} />
            <span className={styles.meta} />
          </div>
        </div>
      )}
      {kind === 'tiles' ? (
        <div className={styles.tiles}>
          {Array.from({ length: TILES }, (_, i) => (
            <div key={i} className={styles.tile}>
              <div className={styles.art} />
              <span className={styles.meta} />
            </div>
          ))}
        </div>
      ) : (
        <div className={styles.rows}>
          {Array.from({ length: ROWS }, (_, i) => (
            <span key={i} className={styles.row} />
          ))}
        </div>
      )}
    </div>
  );
}
