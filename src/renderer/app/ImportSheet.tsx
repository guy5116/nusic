import { t } from '../../shared/i18n';
import { useUi } from '../stores/ui';
import { Button, Dialog } from '../ui/controls';
import styles from './ImportSheet.module.css';

/** Placeholder until 2.5: shows a link that arrived by deep link or CLI. Never fetches it. */
export function ImportSheet(): React.JSX.Element {
  const { open, url } = useUi((s) => s.importSheet);
  const close = useUi((s) => s.closeImport);
  return (
    <Dialog isOpen={open} onClose={close} title={t('import.sheet.title')} ui="import-sheet">
      <p className={styles.label}>{t('import.sheet.source')}</p>
      <p className={url ? styles.url : styles.hint} data-testid="import-url">
        {url ?? t('import.sheet.none')}
      </p>
      <p className={styles.notice}>{t('import.sheet.notice')}</p>
      <Button variant="primary" onPress={close} autoFocus>
        {t('import.sheet.cancel')}
      </Button>
    </Dialog>
  );
}
