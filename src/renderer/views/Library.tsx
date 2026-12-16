import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import styles from './Library.module.css';

/** What the browse views show while the library is empty. */
export function EmptyLibrary(): React.JSX.Element {
  return (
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
  );
}
