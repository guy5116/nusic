import { t } from '../../shared/i18n';
import { useUi } from '../stores/ui';
import styles from './RightPanel.module.css';

/** The right-panel slot; Up Next fills it in 1.4, lyrics in 4.7. */
export function RightPanel(): React.JSX.Element | null {
  const open = useUi((s) => s.queueOpen);
  if (!open) return null;
  return (
    <aside
      className={styles.panel}
      data-ui="right-panel"
      data-state="queue"
      aria-labelledby="panel-title"
    >
      <h2 id="panel-title" className={styles.title}>
        {t('player.queue')}
      </h2>
      <p className={styles.empty}>{t('empty.queue')}</p>
    </aside>
  );
}
