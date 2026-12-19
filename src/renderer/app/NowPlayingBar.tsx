import {
  BracketsSquareIcon,
  GaugeIcon,
  HeartIcon,
  MoonIcon,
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
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { ToggleButton as AriaToggleButton } from 'react-aria-components';
import { Link } from 'wouter';
import { t } from '../../shared/i18n';
import { SLEEP_MINUTES, SPEEDS, type Chapter } from '../../shared/player';
import { runCommand } from '../commands';
import { ensureRows, rowOf, useLibrary } from '../stores/library';
import { usePlayer, useTrack } from '../stores/player';
import { useSetting } from '../stores/settings';
import { useUi } from '../stores/ui';
import { useWaveform } from '../stores/waveform';
import { Button, MenuButton, MenuItem, Slider, ToggleButton } from '../ui/controls';
import { BeatGlow } from '../viz/BeatGlow';
import { Visualizer, type VisualizerPlace } from '../viz/Visualizer';
import styles from './NowPlayingBar.module.css';
import { BAR_PITCH, barPath, chapterAt } from './peaks';
import { Skin } from './Skin';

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
  const panel = useUi((s) => s.panel);
  const current = usePlayer((s) => s.queue.current);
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
      <Controls />
      <div className={styles.side}>
        {/* The minimal preset leaves these out (phase-6 §6.5). */}
        <div className={styles.optional}>
          <Speed />
          <AbLoop idle={idle} />
          <Sleep />
          <Love id={current} />
        </div>
        <ToggleButton
          aria-label={t('player.lyrics')}
          isSelected={panel === 'lyrics'}
          data-ui="now-playing-lyrics"
          onChange={() => {
            runCommand('view.toggleLyrics', {});
          }}
        >
          <QuotesIcon />
        </ToggleButton>
        <ToggleButton
          aria-label={t('player.queue')}
          isSelected={panel === 'queue'}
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

/** Shuffle, previous, play, next and repeat over the seek bar; Stage view shows them too. */
/** `hidden`: Stage's idle chrome, faded out (its beat glow then rests). */
export function Controls({
  place = 'bar',
  hidden = false,
}: {
  place?: VisualizerPlace;
  hidden?: boolean;
}): React.JSX.Element {
  const idle = usePlayer((s) => s.queue.current === null);
  const shuffle = usePlayer((s) => s.queue.shuffle);
  const repeat = usePlayer((s) => s.queue.repeat);
  const playing = usePlayer((s) => s.deck.playing);
  return (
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
        <span className={styles.play}>
          <BeatGlow place={place} hidden={hidden} />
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
        </span>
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
  );
}

/** Playback speed (phase-4 §4.4): the rate shows when it isn't 1×. */
function Speed(): React.JSX.Element {
  const speed = usePlayer((s) => s.deck.speed);
  const rate = (r: number) => t('player.speedValue', { rate: r });
  return (
    <span
      className={styles.extra}
      data-ui="now-playing-speed"
      data-state={speed === 1 ? 'off' : 'on'}
    >
      <MenuButton
        label={t(speed === 1 ? 'player.speedLabel' : 'player.speedLabelOn', { rate: speed })}
        icon={speed === 1 ? <GaugeIcon /> : <span className={styles.extraText}>{rate(speed)}</span>}
        onAction={(key) => {
          const r = SPEEDS.find((x) => String(x) === key);
          if (r !== undefined) runCommand('player.speed', { rate: r });
        }}
      >
        {SPEEDS.map((r) => (
          <MenuItem key={r} id={String(r)} textValue={rate(r)}>
            {rate(r)}
          </MenuItem>
        ))}
      </MenuButton>
    </span>
  );
}

/** A–B loop (phase-4 §4.4): press at A, at B, then to clear. */
function AbLoop({ idle }: { idle: boolean }): React.JSX.Element {
  const loop = usePlayer((s) => s.deck.loop);
  const state = loop === null ? 'off' : loop.b === null ? 'a' : 'on';
  const label = { off: 'player.abLoop', a: 'player.abLoopA', on: 'player.abLoopOn' }[state];
  return (
    <ToggleButton
      aria-label={t(label)}
      isSelected={state !== 'off'}
      isDisabled={idle && state === 'off'}
      data-ui="now-playing-ab-loop"
      data-state={state}
      onChange={() => {
        runCommand('player.abLoop', {});
      }}
    >
      <BracketsSquareIcon weight={state === 'on' ? 'bold' : 'regular'} />
    </ToggleButton>
  );
}

/** The sleep timer (phase-4 §4.4), with the time left while it counts down. */
function Sleep(): React.JSX.Element {
  const sleep = usePlayer((s) => s.queue.sleep);
  const at = sleep && 'at' in sleep ? sleep.at : null;
  // The clock as of the last tick for this timer; the time left shows from the first tick.
  const [tick, setTick] = useState({ at: 0, now: 0 });
  useEffect(() => {
    if (at === null) return;
    const timer = setInterval(() => {
      setTick({ at, now: Date.now() });
    }, 250);
    return () => {
      clearInterval(timer);
    };
  }, [at]);
  const left = at !== null && tick.at === at ? formatTime(Math.max(0, at - tick.now) / 1000) : null;
  const label =
    sleep && 'endOfTrack' in sleep
      ? t('player.sleepTrack')
      : left !== null
        ? t('player.sleepLeft', { time: left })
        : t('player.sleep');
  return (
    <span
      className={styles.extra}
      data-ui="now-playing-sleep"
      data-state={sleep === null ? 'off' : at === null ? 'track' : 'timer'}
    >
      <MenuButton
        label={label}
        icon={
          <>
            <MoonIcon weight={sleep ? 'fill' : 'regular'} />
            {left !== null && <span className={styles.extraText}>{left}</span>}
          </>
        }
        onAction={(key) => {
          if (key === 'track') runCommand('player.sleepAfterTrack', {});
          else if (key === 'off') runCommand('player.sleepOff', {});
          const m = SLEEP_MINUTES.find((x) => String(x) === key);
          if (m !== undefined) runCommand('player.sleep', { minutes: m });
        }}
      >
        {SLEEP_MINUTES.map((m) => (
          <MenuItem key={m} id={String(m)}>
            {t('player.sleepMinutes', { count: m })}
          </MenuItem>
        ))}
        <MenuItem id="track">{t('player.sleepAfterTrack')}</MenuItem>
        {sleep && <MenuItem id="off">{t('player.sleepOff')}</MenuItem>}
      </MenuButton>
    </span>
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
      {/* A double-click opens Stage view (phase-7 §7.1); F11 and the palette do too. */}
      <div
        className={styles.art}
        data-ui="now-playing-art"
        onDoubleClick={() => {
          runCommand('view.toggleStage', {});
        }}
      >
        <Skin hash={track?.art ?? null} size={256} />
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
      {/* A mini visualizer (phase-7 §7.2), when one is chosen. */}
      <span className={styles.viz} data-ui="now-playing-viz">
        <Visualizer place="bar" />
      </span>
    </div>
  );
}

/**
 * Seek bar: follows the engine, except while the user drags it; shows the time under the pointer.
 * With `layout.waveform`, the song's waveform and chapter markers lie under the slider once they
 * are in (phase-7 §7.3, ADR-480); the slider itself, and with it the keyboard and screen readers,
 * works as before.
 */
function Progress(): React.JSX.Element {
  const position = usePlayer((s) => s.deck.position);
  const duration = usePlayer((s) => s.deck.duration);
  const approximate = usePlayer((s) => s.deck.approximate);
  const remaining = useSetting('layout.showRemainingTime');
  const waveOn = useSetting('layout.waveform');
  const wave = useWaveform((s) => (waveOn ? s.wave : null));
  const waveId = useWaveform((s) => s.trackId);
  const peaks = wave?.peaks?.length ? wave.peaks : null;
  // Chapters come with the waveform: the plain bar has no marks, so it names none either.
  const chapters = peaks ? (wave?.chapters ?? []) : [];
  const [scrub, setScrub] = useState<number | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const shown = Math.min(scrub ?? position, duration);
  const marked = approximate && scrub === null;
  const mark = (time: string): string => (marked ? t('player.approximateTime', { time }) : time);
  const right = remaining
    ? mark(t('player.remaining', { time: formatTime(duration - shown) }))
    : formatTime(duration);
  const at = (share: number): string => {
    const time = formatTime(share * duration);
    const title = chapterAt(chapters, share * duration * 1000)?.title;
    return title ? t('player.chapterTime', { time, title }) : time;
  };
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
        // The waveform's height whenever it is on, so nothing moves when the peaks arrive.
        className={waveOn ? `${styles.seek ?? ''} ${styles.tall ?? ''}` : styles.seek}
        data-ui="now-playing-seek"
        data-state={peaks ? 'waveform' : 'plain'}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.min(Math.max((e.clientX - r.left) / r.width, 0), 1));
        }}
        onPointerLeave={() => {
          setHover(null);
        }}
      >
        {peaks && (
          // A new song's waveform grows in afresh.
          <Waveform
            key={waveId}
            peaks={peaks}
            chapters={chapters}
            duration={duration}
            progress={duration > 0 ? shown / duration : 0}
          />
        )}
        <Slider
          aria-label={t('player.position')}
          minValue={0}
          maxValue={duration || 1}
          step={1}
          formatOptions={seconds}
          value={shown}
          isDisabled={duration === 0}
          bare={peaks !== null}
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
            {at(hover)}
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

/**
 * The song's waveform under the seek slider, which keeps the pointer. Played and unplayed are two
 * copies of one path; opposite transforms reveal the played one, so playback moves it on the
 * compositor with no repaint, and only when it reaches the next bar: between bars a position
 * update changes nothing on the page. A gap in the bars marks where each chapter starts. It grows
 * out of the plain bar's line as the peaks arrive (at once under reduced motion, global.css).
 */
function Waveform({
  peaks,
  chapters,
  duration,
  progress,
}: {
  peaks: Uint8Array;
  chapters: readonly Chapter[];
  /** Seconds. */
  duration: number;
  /** Played share, 0–1. */
  progress: number;
}): React.JSX.Element {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => {
      setWidth(Math.round(e?.contentRect.width ?? 0));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);
  const d = useMemo(
    () => barPath(peaks, width, duration > 0 ? chapters.map((c) => c.ms / (duration * 1000)) : []),
    [peaks, width, chapters, duration],
  );
  const played = Math.round(Math.min(Math.max(progress, 0), 1) * Math.floor(width / BAR_PITCH));
  return (
    <div ref={ref} className={styles.wave} data-ui="now-playing-waveform" aria-hidden>
      <Bars d={d} width={width} />
      <Played d={d} width={width} x={played * BAR_PITCH} />
    </div>
  );
}

/** The played copy, `x` px of it shown; drawn again only when that or the bars change. */
const Played = memo(function Played({ d, width, x }: { d: string; width: number; x: number }) {
  return (
    <div
      className={styles.played}
      data-ui="now-playing-waveform-played"
      style={{ transform: `translateX(${String(x - width)}px)` }}
    >
      <div className={styles.unshift} style={{ transform: `translateX(${String(width - x)}px)` }}>
        <Bars d={d} width={width} />
      </div>
    </div>
  );
});

/** One copy of the bars, drawn again only for a new song or width. */
const Bars = memo(function Bars({ d, width }: { d: string; width: number }) {
  return (
    <svg
      className={styles.bars}
      viewBox={`0 0 ${String(Math.max(width, 1))} 100`}
      preserveAspectRatio="none"
    >
      <path d={d} />
    </svg>
  );
});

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
