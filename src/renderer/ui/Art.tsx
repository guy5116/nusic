import { MusicNoteIcon } from '@phosphor-icons/react';
import { useState } from 'react';
import { artUrl, type ArtSize } from '../../shared/covers';
import styles from './Art.module.css';

interface ArtProps {
  /** A cover hash with thumbnails, or null for the placeholder. */
  hash: string | null;
  size: ArtSize;
  /** Accessible name; omit when a visible title sits next to the art. */
  label?: string;
  className?: string;
}

/** Album art, or the placeholder when there is no cover, it isn't ready, or it failed. */
export function Art({ hash, size, label, className }: ArtProps): React.JSX.Element {
  const [broken, setBroken] = useState<string | null>(null);
  const cls = className ? `${styles.art} ${className}` : styles.art;
  if (hash === null || broken === hash) {
    return (
      <div
        className={cls}
        data-ui="art"
        data-state="placeholder"
        {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })}
      >
        <MusicNoteIcon className={styles.icon} />
      </div>
    );
  }
  return (
    <img
      className={cls}
      data-ui="art"
      data-state="ready"
      src={artUrl(hash, size)}
      alt={label ?? ''}
      draggable={false}
      onError={() => {
        setBroken(hash);
      }}
    />
  );
}
