import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import styles from './Library.module.css';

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

/** A library view; the real lists arrive in 1.3. */
export function Library({ titleKey }: { titleKey: string }): React.JSX.Element {
  const count = useTrackCount();
  return (
    <div className={styles.view} data-ui="library-view">
      <h1 className={styles.heading}>{t(titleKey)}</h1>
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
