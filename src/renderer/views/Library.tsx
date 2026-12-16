import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import styles from './Library.module.css';

/** A library view with nothing in it yet; the real lists arrive in 1.3. */
export function Library({ titleKey }: { titleKey: string }): React.JSX.Element {
  return (
    <div className={styles.view} data-ui="library-view">
      <h1 className={styles.heading}>{t(titleKey)}</h1>
      <section className={styles.empty} data-ui="empty-state" aria-labelledby="empty-title">
        <h2 id="empty-title" className={styles.title}>
          {t('empty.library.title')}
        </h2>
        <p className={styles.body}>{t('empty.library.body')}</p>
        <Button
          variant="primary"
          onPress={() => {
            runCommand('import.openSheet', {});
          }}
        >
          {t('empty.library.action')}
        </Button>
      </section>
    </div>
  );
}
