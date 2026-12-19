// The Classic now-playing skin (phase-7 §7.4, ADR-494, ADR-495): the user's Winamp skin, drawn by
// Webamp in a nusic-viz://skin frame. The UI posts it the deck and the song; in Stage view its
// buttons and sliders come back as Nusic's own commands. Only messages from that frame's window,
// at its origin, that parse are heard. No skin, or one that fails, shows the cover.
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { SKIN_ORIGIN } from '../../shared/constants';
import type { ArtSize } from '../../shared/covers';
import { t } from '../../shared/i18n';
import type { DeckState, TrackSummary } from '../../shared/player';
import { FromSkinSchema, SKIN_FRAME, type FromSkin, type ToSkin } from '../../shared/skin-frame';
import { runCommand } from '../commands';
import { usePlayer, useTrack } from '../stores/player';
import { useUi } from '../stores/ui';
import { Art } from '../ui/Art';
import { useFullMotion } from '../viz/Visualizer';
import styles from './Skin.module.css';

/** A frame that hasn't said it draws by then shows the cover. */
const READY_MS = 10_000;

const onVisibility = (changed: () => void): (() => void) => {
  document.addEventListener('visibilitychange', changed);
  return () => {
    document.removeEventListener('visibilitychange', changed);
  };
};
const visible = (): boolean => document.visibilityState === 'visible';

const text = (s: string): string => s.slice(0, 1000);
function message(deck: DeckState, track: TrackSummary | null | undefined, still: boolean): ToSkin {
  const length = deck.duration > 0 ? deck.duration : (track?.durationMs ?? 0) / 1000;
  const clamp = (s: number): number => Math.min(Math.max(s, 0), 86_400);
  return {
    type: 'state',
    track:
      deck.trackId === null || !track
        ? null
        : {
            title: text(track.title),
            artist: text(track.artist),
            album: text(track.album),
            duration: clamp(length),
          },
    playing: deck.playing,
    position: clamp(deck.position),
    volume: deck.volume,
    still,
  };
}

/** A click in the skin, as Nusic's command (ADR-494). */
function run(m: FromSkin): void {
  switch (m.type) {
    case 'play':
    case 'pause':
    case 'stop':
      runCommand(`playback.${m.type}`, {});
      break;
    case 'next':
    case 'previous':
      runCommand(`queue.${m.type}`, {});
      break;
    case 'seek':
      runCommand('player.seek', { to: m.to });
      break;
    case 'volume':
      runCommand('player.volume', { to: m.to });
      break;
    default:
  }
}

export function ClassicSkin({
  id,
  hash,
  size,
  interactive,
}: {
  /** The imported skin (`appearance.classicSkin`). */
  id: string;
  hash: string | null;
  size: ArtSize;
  /** Stage view: its controls work. In the bar it is a picture. */
  interactive: boolean;
}): React.JSX.Element {
  const frame = useRef<HTMLIFrameElement>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const trackId = usePlayer((s) => s.deck.trackId);
  const track = useTrack(trackId);
  const playing = usePlayer((s) => s.deck.playing);
  const covered = useUi((s) => !interactive && s.stage);
  const full = useFullMotion();
  const shown = useSyncExternalStore(onVisibility, visible);
  const still = !full || covered || !shown;
  const interactiveRef = useRef(interactive);
  useEffect(() => {
    interactiveRef.current = interactive;
  }, [interactive]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setState((s) => (s === 'loading' ? 'failed' : s));
    }, READY_MS);
    const listen = (e: MessageEvent<unknown>): void => {
      if (e.source !== frame.current?.contentWindow || e.origin !== SKIN_ORIGIN) return;
      const m = FromSkinSchema.safeParse(e.data);
      if (!m.success) return;
      if (m.data.type === 'ready' || m.data.type === 'failed') {
        clearTimeout(timer);
        setState(m.data.type);
      } else if (interactiveRef.current) run(m.data);
    };
    addEventListener('message', listen);
    return () => {
      clearTimeout(timer);
      removeEventListener('message', listen);
    };
  }, []);

  useEffect(() => {
    if (state !== 'ready') return;
    const post = (): void => {
      frame.current?.contentWindow?.postMessage(
        message(usePlayer.getState().deck, track, still),
        SKIN_ORIGIN,
      );
    };
    post();
    return usePlayer.subscribe((s, prev) => {
      if (s.deck !== prev.deck) post();
    });
  }, [state, track, still]);

  // A click in the skin focuses its frame, where Nusic's keys don't reach: focus comes straight
  // back. The frame has no keys of its own (ADR-499).
  useEffect(() => {
    const el = frame.current;
    if (!interactive || !el) return;
    // Focus going into the frame blurs this window.
    const back = (): void => {
      setTimeout(() => {
        if (document.activeElement === el) el.blur();
      });
    };
    addEventListener('blur', back);
    return () => {
      removeEventListener('blur', back);
    };
  }, [interactive]);

  if (state === 'failed') return <Art hash={hash} size={size} />;
  return (
    <div
      className={styles.skin}
      data-ui="skin"
      data-skin="classic"
      data-state={
        state === 'loading' ? 'loading' : trackId === null ? 'idle' : playing ? 'playing' : 'paused'
      }
      // Its controls repeat Nusic's own, which have keys and labels (ADR-499).
      aria-hidden
    >
      <iframe
        ref={frame}
        className={styles.classic}
        src={SKIN_FRAME.src(id)}
        sandbox={SKIN_FRAME.sandbox}
        referrerPolicy="no-referrer"
        title={t('skin.frame')}
        tabIndex={-1}
        data-ui="skin-frame"
        data-interactive={interactive || undefined}
      />
    </div>
  );
}
