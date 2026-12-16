import { t } from '../../shared/i18n';
import { useUi } from '../stores/ui';
import styles from './ImportSheet.module.css';

/** Placeholder until 2.5: shows a link that arrived by deep link or CLI. Never fetches it. */
export function ImportSheet(): React.JSX.Element | null {
  const { open, url } = useUi((s) => s.importSheet);
  const close = useUi((s) => s.closeImport);
  if (!open) return null;
  return (
    <div className={styles.backdrop} data-ui="import-sheet">
      <div role="dialog" aria-modal="true" aria-labelledby="import-title" className={styles.sheet}>
        <h2 id="import-title" className={styles.title}>
          {t('import.sheet.title')}
        </h2>
        <p className={styles.label}>{t('import.sheet.source')}</p>
        <p className={styles.url} data-testid="import-url">
          {url ?? t('import.sheet.none')}
        </p>
        <p className={styles.notice}>{t('import.sheet.notice')}</p>
        <button type="button" className={styles.button} onClick={close} autoFocus>
          {t('import.sheet.cancel')}
        </button>
      </div>
    </div>
  );
}
