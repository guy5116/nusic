// The mini player (phase-5 §5.1): a strip, the square cover, or one line of text. It mirrors the
// UI's player store (deck state over its own engine port, the queue from main) and sends only
// transport and window commands, which main dispatches with the `mini` origin (ADR-314).
import {
  ArrowsOutSimpleIcon,
  PauseIcon,
  PlayIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SquaresFourIcon,
  XIcon,
} from '@phosphor-icons/react';
import { t } from '../shared/i18n';
import { MINI_LAYOUTS } from '../shared/windows';
import { runCommand } from '../renderer/commands';
import { usePlayer, useTrack } from '../renderer/stores/player';
import { useSetting } from '../renderer/stores/settings';
import { Art } from '../renderer/ui/Art';
import { Button } from '../renderer/ui/controls';
import styles from './Mini.module.css';

export function Mini(): React.JSX.Element {
  const layout = useSetting('mini.layout');
  const current = usePlayer((s) => s.queue.current);
  const playing = usePlayer((s) => s.deck.playing);
  const track = useTrack(current);
  const idle = current === null;
  const title = idle
    ? t('player.nothing')
    : track === undefined
      ? ''
      : (track?.title ?? t('player.unknownTrack'));
  const artist = idle || track === undefined ? '' : track?.artist || t('player.unknownArtist');
  const next = MINI_LAYOUTS[(MINI_LAYOUTS.indexOf(layout) + 1) % MINI_LAYOUTS.length] ?? 'strip';
  return (
    <main
      className={styles.mini}
      data-ui="mini"
      data-layout={layout}
      data-state={idle ? 'idle' : playing ? 'playing' : 'paused'}
      aria-label={t('mini.title')}
    >
      {layout !== 'text' && (
        <div className={styles.art} data-ui="mini-art">
          <Art hash={track?.art ?? null} size={layout === 'art' ? 256 : 64} />
        </div>
      )}
      <div className={styles.info} data-ui="mini-info">
        <p className={styles.title} data-ui="mini-title">
          {title}
        </p>
        {artist && (
          <p className={styles.artist} data-ui="mini-artist">
            {artist}
          </p>
        )}
      </div>
      <div className={styles.transport} data-ui="mini-transport">
        {layout !== 'text' && (
          <Button
            variant="icon"
            aria-label={t('player.previous')}
            isDisabled={idle}
            onPress={() => {
              runCommand('queue.previous', {});
            }}
          >
            <SkipBackIcon weight="fill" />
          </Button>
        )}
        <Button
          variant="icon"
          data-ui="mini-toggle"
          aria-label={t(playing ? 'player.pause' : 'player.play')}
          isDisabled={idle}
          onPress={() => {
            runCommand('playback.toggle', {});
          }}
        >
          {playing ? <PauseIcon weight="fill" /> : <PlayIcon weight="fill" />}
        </Button>
        <Button
          variant="icon"
          aria-label={t('player.next')}
          isDisabled={idle}
          onPress={() => {
            runCommand('queue.next', {});
          }}
        >
          <SkipForwardIcon weight="fill" />
        </Button>
      </div>
      <div className={styles.window} data-ui="mini-window">
        <Button
          variant="icon"
          aria-label={t('mini.layout')}
          onPress={() => {
            runCommand('mini.setLayout', { layout: next });
          }}
        >
          <SquaresFourIcon />
        </Button>
        <Button
          variant="icon"
          aria-label={t('mini.expand')}
          onPress={() => {
            runCommand('window.show', {});
          }}
        >
          <ArrowsOutSimpleIcon />
        </Button>
        <Button
          variant="icon"
          aria-label={t('mini.close')}
          onPress={() => {
            runCommand('mini.toggle', {});
          }}
        >
          <XIcon />
        </Button>
      </div>
      {layout !== 'text' && <Progress />}
    </main>
  );
}

/** A thin bar; seeking stays in the main window. */
function Progress(): React.JSX.Element {
  const position = usePlayer((s) => s.deck.position);
  const duration = usePlayer((s) => s.deck.duration);
  const done = duration > 0 ? Math.min(1, position / duration) : 0;
  return (
    <div
      className={styles.progress}
      data-ui="mini-progress"
      role="progressbar"
      aria-label={t('player.position')}
      aria-valuemin={0}
      aria-valuemax={Math.round(duration)}
      aria-valuenow={Math.round(Math.min(position, duration))}
    >
      <div className={styles.fill} style={{ transform: `scaleX(${String(done)})` }} />
    </div>
  );
}
