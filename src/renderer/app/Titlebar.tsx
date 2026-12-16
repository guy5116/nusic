import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import styles from './Titlebar.module.css';

export function Titlebar(): React.JSX.Element {
  return (
    <header className={styles.bar} data-ui="titlebar">
      <span className={styles.drag} />
      <div className={styles.controls}>
        <button
          type="button"
          className={styles.btn}
          aria-label={t('titlebar.minimize')}
          onClick={() => {
            runCommand('window.minimize', {});
          }}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M1 5h8" />
          </svg>
        </button>
        <button
          type="button"
          className={styles.btn}
          aria-label={t('titlebar.maximize')}
          onClick={() => {
            runCommand('window.toggleMaximize', {});
          }}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <rect x="1.5" y="1.5" width="7" height="7" />
          </svg>
        </button>
        <button
          type="button"
          className={`${styles.btn} ${styles.close}`}
          aria-label={t('titlebar.close')}
          onClick={() => {
            runCommand('window.close', {});
          }}
        >
          <svg viewBox="0 0 10 10" aria-hidden="true">
            <path d="M2 2l6 6M8 2l-6 6" />
          </svg>
        </button>
      </div>
    </header>
  );
}
