// Safe mode is on, and how to leave it (phase-6 §6.4): a bar at the top of the content sheet on
// every view. No theme or user stylesheet loads in safe mode, so nothing restyles it.
import { useEffect, useState } from 'react';
import { ShieldWarningIcon } from '@phosphor-icons/react';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import styles from './SafeMode.module.css';

export function SafeModeBar(): React.JSX.Element | null {
  const [on, setOn] = useState(false);
  useEffect(() => {
    void window.nusic.app.info({}).then((r) => {
      setOn(r.ok && r.value.safeMode);
    });
  }, []);
  if (!on) return null;
  return (
    <div className={styles.bar} role="status" data-ui="safe-mode">
      <ShieldWarningIcon className={styles.icon} aria-hidden />
      <p className={styles.text}>
        <strong>{t('safeMode.title')}</strong> {t('safeMode.body')}
      </p>
      <Button
        onPress={() => {
          runCommand('app.leaveSafeMode', {});
        }}
      >
        {t('safeMode.leave')}
      </Button>
    </div>
  );
}
