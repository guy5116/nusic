import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { useNotices } from '../stores/notices';
import styles from './Notices.module.css';

export function Notices(): React.JSX.Element {
  const items = useNotices((s) => s.items);
  const dismiss = useNotices((s) => s.dismiss);
  // Only the newest change can be undone from its notice.
  const undoable = items.findLast((n) => n.undo !== undefined)?.id;
  return (
    <section className={styles.region} aria-live="polite" data-ui="notices">
      {items.map((n) => (
        <div
          key={n.id}
          className={styles.notice}
          data-state={n.level}
          role={n.level === 'error' ? 'alert' : 'status'}
        >
          <p className={styles.text}>{t(n.messageKey, n.params ?? {})}</p>
          {n.id === undoable && (
            <button
              type="button"
              className={styles.undo}
              data-ui="notice-undo"
              onClick={() => {
                dismiss(n.id);
                runCommand('edit.undo', { entry: n.undo });
              }}
            >
              {t('notice.undo.action')}
            </button>
          )}
          {n.action && (
            <button
              type="button"
              className={styles.undo}
              data-ui="notice-action"
              onClick={() => {
                dismiss(n.id);
                if (n.action)
                  void window.nusic.commands.dispatch({
                    id: n.action.command,
                    args: {},
                    origin: 'menu',
                  });
              }}
            >
              {t(n.action.labelKey)}
            </button>
          )}
          <button
            type="button"
            className={styles.close}
            onClick={() => {
              dismiss(n.id);
            }}
            aria-label={t('import.sheet.cancel')}
          >
            ×
          </button>
        </div>
      ))}
    </section>
  );
}
