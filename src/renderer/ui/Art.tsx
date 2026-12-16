// Album art. Covers arrive with milestone 1.2, which replaces this file (same props); until then
// every album shows the placeholder (ADR-064).
import { VinylRecordIcon } from '@phosphor-icons/react';
import styles from './Art.module.css';

export function Art({
  hash: _hash,
  size,
  label,
  className,
}: {
  /** The cover's content hash, from `AlbumRow.art`; `null` shows the placeholder. */
  hash: string | null;
  /** Rendered size in px (picks the thumbnail size once covers exist). */
  size: number;
  /** Alt text; omit for decorative art next to its own title. */
  label?: string;
  className?: string;
}): React.JSX.Element {
  return (
    <div
      className={`${styles.art ?? ''} ${className ?? ''}`}
      data-ui="art"
      data-state="placeholder"
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
      aria-hidden={label === undefined || undefined}
    >
      <VinylRecordIcon size={Math.round(size * 0.36)} weight="thin" />
    </div>
  );
}
