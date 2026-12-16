import {
  MusicNoteIcon,
  PlayIcon,
  QueueIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SpeakerHighIcon,
} from '@phosphor-icons/react';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { useUi } from '../stores/ui';
import { Button, Slider, ToggleButton } from '../ui/controls';
import styles from './NowPlayingBar.module.css';

/** Idle state until the queue arrives in 1.4; transport and volume wire up there. */
export function NowPlayingBar(): React.JSX.Element {
  const queueOpen = useUi((s) => s.queueOpen);
  return (
    <footer className={styles.bar} data-ui="now-playing" data-state="idle">
      <div className={styles.track}>
        <div className={styles.art} data-ui="now-playing-art">
          <MusicNoteIcon />
        </div>
        <p className={styles.title}>{t('player.nothing')}</p>
      </div>
      <div className={styles.center}>
        <div className={styles.transport}>
          <Button variant="icon" aria-label={t('player.previous')} isDisabled>
            <SkipBackIcon weight="fill" />
          </Button>
          <Button variant="primary" aria-label={t('player.play')} isDisabled>
            <PlayIcon weight="fill" />
          </Button>
          <Button variant="icon" aria-label={t('player.next')} isDisabled>
            <SkipForwardIcon weight="fill" />
          </Button>
        </div>
        <div className={styles.progress}>
          <span className={styles.time}>0:00</span>
          <Slider aria-label={t('player.position')} value={0} isDisabled />
          <span className={styles.time}>0:00</span>
        </div>
      </div>
      <div className={styles.side}>
        <SpeakerHighIcon className={styles.speaker} aria-hidden="true" />
        <div className={styles.volume}>
          <Slider aria-label={t('player.volume')} value={100} isDisabled />
        </div>
        <ToggleButton
          aria-label={t('player.queue')}
          isSelected={queueOpen}
          onChange={() => {
            runCommand('view.toggleQueue', {});
          }}
        >
          <QueueIcon />
        </ToggleButton>
      </div>
    </footer>
  );
}
