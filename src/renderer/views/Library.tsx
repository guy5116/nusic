import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { runCommand } from '../commands';
import { Art } from '../ui/Art';
import { Button } from '../ui/controls';
import styles from './Library.module.css';

type Album = RequestOutput<'library.recentAlbums'>['albums'][number];

/** Tracks in the library, kept current as scans land. */
function useTrackCount(): number | null {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const load = (): void => {
      void window.nusic.library.roots({}).then((r) => {
        if (r.ok) setCount(r.value.tracks);
      });
    };
    load();
    return window.nusic.on('library.changed', load);
  }, []);
  return count;
}

/** Newest albums with their art; covers appear as their thumbnails become ready. */
function useRecentAlbums(): Album[] {
  const [albums, setAlbums] = useState<Album[]>([]);
  useEffect(() => {
    const load = (): void => {
      void window.nusic.library.recentAlbums({ limit: 12 }).then((r) => {
        if (r.ok) setAlbums(r.value.albums);
      });
    };
    load();
    return window.nusic.on('library.changed', load);
  }, []);
  return albums;
}

function RecentAlbums({ albums }: { albums: Album[] }): React.JSX.Element {
  return (
    <section className={styles.recent} data-ui="recent-albums" aria-labelledby="recent-title">
      <h2 id="recent-title" className={styles.recentTitle}>
        {t('library.recent')}
      </h2>
      <ul className={styles.tiles}>
        {albums.map((a) => (
          <li key={a.id} className={styles.tile} data-ui="album-tile">
            <Art hash={a.art} size={256} />
            <p className={styles.album}>{a.title}</p>
            {a.artist !== null && <p className={styles.artist}>{a.artist}</p>}
          </li>
        ))}
      </ul>
    </section>
  );
}

/** A library view; the real lists arrive in 1.3. */
export function Library({ titleKey }: { titleKey: string }): React.JSX.Element {
  const count = useTrackCount();
  const albums = useRecentAlbums();
  return (
    <div className={styles.view} data-ui="library-view">
      <h1 className={styles.heading}>{t(titleKey)}</h1>
      {count !== null && count > 0 && albums.length > 0 && <RecentAlbums albums={albums} />}
      {count !== null && count > 0 ? (
        <section className={styles.empty} data-ui="library-summary">
          <h2 className={styles.title}>{t('library.count', { count })}</h2>
          <p className={styles.body}>{t('library.countHint')}</p>
        </section>
      ) : (
        <section className={styles.empty} data-ui="empty-state" aria-labelledby="empty-title">
          <h2 id="empty-title" className={styles.title}>
            {t('empty.library.title')}
          </h2>
          <p className={styles.body}>{t('empty.library.body')}</p>
          <div className={styles.actions}>
            <Button
              variant="primary"
              onPress={() => {
                runCommand('import.openSheet', {});
              }}
            >
              {t('empty.library.action')}
            </Button>
            <Button
              onPress={() => {
                // Show the folder list first, so the scan's progress is in view.
                runCommand('nav.go', { view: 'folders' });
                runCommand('library.addFolder', { mode: 'watched' });
              }}
            >
              {t('empty.library.addFolder')}
            </Button>
          </div>
        </section>
      )}
    </div>
  );
}
