import {
  MusicNoteIcon,
  PauseIcon,
  PlayIcon,
  QueueIcon,
  RepeatIcon,
  RepeatOnceIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
} from '@phosphor-icons/react';
import { useState } from 'react';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { usePlayer, useTrack } from '../stores/player';
import { useUi } from '../stores/ui';
import { Button, Slider, ToggleButton } from '../ui/controls';
import styles from './NowPlayingBar.module.css';

/** m:ss, or h:mm:ss from an hour. */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60) % 60);
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${String(Math.floor(s / 3600))}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

const repeatLabel = { off: 'player.repeatOff', all: 'player.repeatAll', one: 'player.repeatOne' };

export function NowPlayingBar(): React.JSX.Element {
  const queueOpen = useUi((s) => s.queueOpen);
  const current = usePlayer((s) => s.queue.current);
  const shuffle = usePlayer((s) => s.queue.shuffle);
  const repeat = usePlayer((s) => s.queue.repeat);
  const playing = usePlayer((s) => s.deck.playing);
  const idle = current === null;
  return (
    <footer
      className={styles.bar}
      data-ui="now-playing"
      data-state={idle ? 'idle' : playing ? 'playing' : 'paused'}
    >
      <TrackInfo id={current} />
      <div className={styles.center}>
        <div className={styles.transport}>
          <ToggleButton
            aria-label={t('player.shuffle')}
            isSelected={shuffle}
            onChange={() => {
              runCommand('player.shuffle', {});
            }}
          >
            <ShuffleIcon />
          </ToggleButton>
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
          <Button
            variant="primary"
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
          <ToggleButton
            aria-label={t(repeatLabel[repeat])}
            isSelected={repeat !== 'off'}
            onChange={() => {
              runCommand('player.repeat', {});
            }}
          >
            {repeat === 'one' ? <RepeatOnceIcon /> : <RepeatIcon />}
          </ToggleButton>
        </div>
        <Progress />
      </div>
      <div className={styles.side}>
        <Volume />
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

function TrackInfo({ id }: { id: number | null }): React.JSX.Element {
  const track = useTrack(id);
  return (
    <div className={styles.track}>
      <div className={styles.art} data-ui="now-playing-art">
        <MusicNoteIcon />
      </div>
      {id === null ? (
        <p className={styles.idle}>{t('player.nothing')}</p>
      ) : (
        <div className={styles.meta}>
          <p className={styles.title} data-ui="now-playing-title">
            {track === undefined ? '' : (track?.title ?? t('player.unknownTrack'))}
          </p>
          <p className={styles.artist} data-ui="now-playing-artist">
            {track === undefined ? '' : track?.artist || t('player.unknownArtist')}
          </p>
        </div>
      )}
    </div>
  );
}

/** Seek bar: follows the engine, except while the user drags it. */
function Progress(): React.JSX.Element {
  const position = usePlayer((s) => s.deck.position);
  const duration = usePlayer((s) => s.deck.duration);
  const approximate = usePlayer((s) => s.deck.approximate);
  const [scrub, setScrub] = useState<number | null>(null);
  const shown = Math.min(scrub ?? position, duration);
  const marked = approximate && scrub === null;
  return (
    <div className={styles.progress}>
      <span
        className={styles.time}
        data-ui="now-playing-elapsed"
        data-state={marked ? 'approximate' : 'exact'}
        title={marked ? t('player.approximateHint') : undefined}
      >
        {marked ? t('player.approximateTime', { time: formatTime(shown) }) : formatTime(shown)}
      </span>
      <Slider
        aria-label={t('player.position')}
        minValue={0}
        maxValue={duration || 1}
        step={1}
        value={shown}
        isDisabled={duration === 0}
        onChange={setScrub}
        onChangeEnd={(to) => {
          setScrub(null);
          runCommand('player.seek', { to });
        }}
      />
      <span className={styles.time} data-ui="now-playing-duration">
        {formatTime(duration)}
      </span>
    </div>
  );
}

function Volume(): React.JSX.Element {
  const volume = usePlayer((s) => s.deck.volume);
  const muted = usePlayer((s) => s.deck.muted);
  const [drag, setDrag] = useState<number | null>(null);
  return (
    <>
      <ToggleButton
        aria-label={t('player.mute')}
        isSelected={muted}
        onChange={() => {
          runCommand('player.toggleMute', {});
        }}
      >
        {muted ? <SpeakerSlashIcon /> : <SpeakerHighIcon />}
      </ToggleButton>
      <div className={styles.volume}>
        <Slider
          aria-label={t('player.volume')}
          value={Math.round((drag ?? volume) * 100)}
          onChange={(v) => {
            setDrag(v / 100);
            runCommand('player.volume', { to: v / 100 });
          }}
          onChangeEnd={() => {
            setDrag(null);
          }}
        />
      </div>
    </>
  );
}
