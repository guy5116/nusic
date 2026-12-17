import {
  HeartIcon,
  PauseIcon,
  PlayIcon,
  QueueIcon,
  QuotesIcon,
  RepeatIcon,
  RepeatOnceIcon,
  ShuffleIcon,
  SkipBackIcon,
  SkipForwardIcon,
  SpeakerHighIcon,
  SpeakerSlashIcon,
} from '@phosphor-icons/react';
import { Fragment, useEffect, useState } from 'react';
import { ToggleButton as AriaToggleButton } from 'react-aria-components';
import { Link } from 'wouter';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { ensureRows, rowOf, useLibrary } from '../stores/library';
import { usePlayer, useTrack } from '../stores/player';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { Art } from '../ui/Art';
import { Button, Slider, ToggleButton } from '../ui/controls';
import styles from './NowPlayingBar.module.css';

/** m:ss, or h:mm:ss from an hour. */
export function formatTime(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const mm = String(Math.floor(s / 60) % 60);
  const ss = String(s % 60).padStart(2, '0');
  return s >= 3600 ? `${String(Math.floor(s / 3600))}:${mm.padStart(2, '0')}:${ss}` : `${mm}:${ss}`;
}

/** The seek slider's value text, so screen readers hear "72 seconds", not "72". */
const seconds: Intl.NumberFormatOptions = {
  style: 'unit',
  unit: 'second',
  unitDisplay: 'long',
  maximumFractionDigits: 0,
};

const repeatLabel = { off: 'player.repeatOff', all: 'player.repeatAll', one: 'player.repeatOne' };

export function NowPlayingBar(): React.JSX.Element {
  const queueOpen = useUi((s) => s.queueOpen);
  const current = usePlayer((s) => s.queue.current);
  const shuffle = usePlayer((s) => s.queue.shuffle);
  const repeat = usePlayer((s) => s.queue.repeat);
  const playing = usePlayer((s) => s.deck.playing);
  const announcement = usePlayer((s) => s.announcement);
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
        <Love id={current} />
        {/* Lyrics arrive in 4.7 (ADR-070). */}
        <ToggleButton
          aria-label={t('player.lyricsLater')}
          isSelected={false}
          isDisabled
          onChange={() => {
            runCommand('view.toggleLyrics', {});
          }}
        >
          <QuotesIcon />
        </ToggleButton>
        <ToggleButton
          aria-label={t('player.queue')}
          isSelected={queueOpen}
          onChange={() => {
            runCommand('view.toggleQueue', {});
          }}
        >
          <QueueIcon />
        </ToggleButton>
        <Volume />
      </div>
      <div className={styles.srOnly} aria-live="polite" data-ui="now-playing-announcer">
        {announcement}
      </div>
    </footer>
  );
}

/** Loved or not (keybindings.md: Ctrl+L), from the track's library row. */
function Love({ id }: { id: number | null }): React.JSX.Element {
  const rows = useLibrary((s) => s.rows); // re-render as rows arrive or change
  useEffect(() => {
    if (id !== null) ensureRows([id]);
  }, [id, rows]);
  const loved = id !== null && (rowOf(id)?.loved ?? false);
  return (
    <ToggleButton
      aria-label={t('player.love')}
      isSelected={loved}
      isDisabled={id === null}
      data-ui="now-playing-love"
      onChange={() => {
        runCommand('track.love', {});
      }}
    >
      <HeartIcon weight={loved ? 'fill' : 'regular'} />
    </ToggleButton>
  );
}

/** Art, then the title (to its album) and each artist (to their page), as 1.3's routes. */
function TrackInfo({ id }: { id: number | null }): React.JSX.Element {
  const track = useTrack(id);
  return (
    <div className={styles.track}>
      <div className={styles.art} data-ui="now-playing-art">
        <Art hash={track?.art ?? null} size={256} />
      </div>
      {id === null ? (
        <p className={styles.idle}>{t('player.nothing')}</p>
      ) : (
        <div className={styles.meta}>
          <p className={styles.title} data-ui="now-playing-title">
            {track === undefined ? (
              ''
            ) : track === null ? (
              t('player.unknownTrack')
            ) : track.albumId === null ? (
              track.title
            ) : (
              <Link className={styles.link} href={`/album/${String(track.albumId)}`}>
                {track.title}
              </Link>
            )}
          </p>
          <p className={styles.artist} data-ui="now-playing-artist">
            {track === undefined
              ? ''
              : !track?.artists.length
                ? t('player.unknownArtist')
                : track.artists.map((a, i) => (
                    <Fragment key={a.id}>
                      {i > 0 && t('player.artistSeparator')}
                      <Link className={styles.link} href={`/artist/${String(a.id)}`}>
                        {a.name}
                      </Link>
                    </Fragment>
                  ))}
          </p>
        </div>
      )}
    </div>
  );
}

/** Seek bar: follows the engine, except while the user drags it; shows the time under the pointer. */
function Progress(): React.JSX.Element {
  const position = usePlayer((s) => s.deck.position);
  const duration = usePlayer((s) => s.deck.duration);
  const approximate = usePlayer((s) => s.deck.approximate);
  const remaining = useSetting('layout.showRemainingTime');
  const [scrub, setScrub] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const shown = Math.min(scrub ?? position, duration);
  const marked = approximate && scrub === null;
  const mark = (time: string): string => (marked ? t('player.approximateTime', { time }) : time);
  const right = remaining
    ? mark(t('player.remaining', { time: formatTime(duration - shown) }))
    : formatTime(duration);
  return (
    <div className={styles.progress}>
      <span
        className={styles.time}
        data-ui="now-playing-elapsed"
        data-state={marked ? 'approximate' : 'exact'}
        title={marked ? t('player.approximateHint') : undefined}
      >
        {mark(formatTime(shown))}
      </span>
      <div
        className={styles.seek}
        data-ui="now-playing-seek"
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1));
        }}
        onPointerLeave={() => {
          setHover(null);
        }}
      >
        <Slider
          aria-label={t('player.position')}
          minValue={0}
          maxValue={duration || 1}
          step={1}
          formatOptions={seconds}
          value={shown}
          isDisabled={duration === 0}
          onChange={setScrub}
          onChangeEnd={(to) => {
            setScrub(null);
            runCommand('player.seek', { to });
          }}
        />
        {hover !== null && duration > 0 && (
          <span
            className={styles.hoverTime}
            data-ui="now-playing-hover-time"
            style={{ left: `${String(hover * 100)}%` }}
            aria-hidden
          >
            {formatTime(hover * duration)}
          </span>
        )}
      </div>
      <AriaToggleButton
        className={styles.time ?? ''}
        data-ui="now-playing-duration"
        data-state={remaining ? 'remaining' : 'total'}
        aria-label={t('player.remainingTime', { time: right })}
        isSelected={remaining}
        isDisabled={duration === 0}
        onChange={() => {
          runCommand('view.toggleRemainingTime', {});
        }}
      >
        {right}
      </AriaToggleButton>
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
