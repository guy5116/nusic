// Spotify import (phase-3 §3.4, ADR-180 to ADR-187), on the Import playlists page. Off until the
// user connects their own app from Spotify's Developer Dashboard: the page says up front that it
// needs a Premium developer account, walks through the setup, and takes the Client ID, which goes
// straight to main's secret store. Sign-in happens in the browser. Once connected, the picker
// reads the chosen playlists into an import draft; Spotify's own playlists can't be read on this
// tier, so they are shown with the workaround instead.
import { useVirtualizer } from '@tanstack/react-virtual';
import { useEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import {
  CLIENT_ID,
  DASHBOARD_REDIRECT,
  type SpotifyPlaylist,
  type SpotifyStatus,
} from '../../shared/spotify';
import { runCommand } from '../commands';
import { Button, Checkbox, TextField } from '../ui/controls';
import styles from './Spotify.module.css';

const DASHBOARD = 'https://developer.spotify.com/dashboard';
/** The field `spotify.connect` focuses. */
export const SPOTIFY_FIELD = '[data-ui="spotify-client-id"] input';

export function SpotifyCard(): React.JSX.Element {
  const [status, setStatus] = useState<SpotifyStatus | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.spotify.status({}).then((r) => {
      if (live && r.ok) setStatus(r.value);
    });
    const off = window.nusic.on('spotify.changed', setStatus);
    return () => {
      live = false;
      off();
    };
  }, []);
  const state = status?.state ?? 'off';
  // Said before the Client ID is typed, so nobody connects without knowing.
  const weak = (
    <>
      {status?.weakStorage && (
        <p className={styles.warning} role="note">
          {t('spotify.weakStorage')}
        </p>
      )}
      {status?.secretsUnreadable && (
        <p className={styles.warning} role="note" data-ui="secrets-unreadable">
          {t('error.secrets.unreadable')}
        </p>
      )}
    </>
  );
  return (
    <section
      className={styles.card}
      data-ui="spotify"
      data-state={state}
      aria-labelledby="spotify-title"
    >
      <h2 id="spotify-title" className={styles.title}>
        {t('spotify.title')}
      </h2>
      {state === 'connected' && status ? (
        <Connected status={status} />
      ) : state === 'waiting' ? (
        <>
          <p className={styles.status} role="status">
            {t('spotify.waiting')}
          </p>
          <div>
            <Button
              onPress={() => {
                runCommand('spotify.cancelSignIn', {});
              }}
            >
              {t('spotify.cancel')}
            </Button>
            <Button
              data-ui="spotify-copy-link"
              onPress={() => {
                runCommand('spotify.copySignInLink', {});
              }}
            >
              {t('spotify.copyLink')}
            </Button>
          </div>
        </>
      ) : state === 'expired' ? (
        <>
          <p className={styles.problem} role="status">
            {t('spotify.expired')}
          </p>
          {weak}
          <SignIn stored />
        </>
      ) : (
        <>
          <p className={styles.text}>{t('spotify.intro')}</p>
          <p className={styles.note} role="note" data-ui="spotify-premium">
            {t('spotify.premium')}
          </p>
          <SetUp />
          {weak}
          <SignIn stored={status?.hasClientId ?? false} />
        </>
      )}
    </section>
  );
}

function SetUp(): React.JSX.Element {
  return (
    <div className={styles.setup}>
      <h3 className={styles.subheading}>{t('spotify.setup')}</h3>
      <ol className={styles.steps}>
        <li>
          {t('spotify.step1')}{' '}
          {/* Opens in the browser through the window-open handler (openExternalSafe). */}
          <a className={styles.link} href={DASHBOARD} target="_blank" rel="noreferrer">
            {t('spotify.dashboard')}
          </a>
        </li>
        <li>
          {t('spotify.step2')} <code className={styles.uri}>{DASHBOARD_REDIRECT}</code>
        </li>
        <li>{t('spotify.step3')}</li>
        <li>{t('spotify.step4')}</li>
      </ol>
    </div>
  );
}

/** The Client ID field; with one stored, connecting again needs no new one. */
function SignIn({ stored }: { stored: boolean }): React.JSX.Element {
  const [clientId, setClientId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const typed = clientId.trim().toLowerCase();
  const submit = (): void => {
    if (typed && !CLIENT_ID.test(typed)) {
      setError('error.spotify.clientId');
      return;
    }
    setBusy(true);
    setError(null);
    void window.nusic.spotify.signIn(typed ? { clientId: typed } : {}).then((r) => {
      setBusy(false);
      if (r.ok) setClientId('');
      else setError(r.error.messageKey);
    });
  };
  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      {!stored && (
        <TextField
          label={t('spotify.clientId')}
          autoComplete="off"
          spellCheck="false"
          value={clientId}
          onChange={setClientId}
          maxLength={64}
          data-ui="spotify-client-id"
        />
      )}
      {error && (
        <p className={styles.error} role="alert">
          {t(error)}
        </p>
      )}
      <p className={styles.hint}>{t('spotify.sends')}</p>
      <div className={styles.actions}>
        <Button variant="primary" type="submit" isDisabled={busy || (!stored && typed === '')}>
          {stored ? t('spotify.reconnect') : t('spotify.connect')}
        </Button>
        {stored && (
          <Button
            onPress={() => {
              runCommand('spotify.disconnect', {});
            }}
          >
            {t('spotify.disconnect')}
          </Button>
        )}
      </div>
    </form>
  );
}

const ROW_H = 44;

function Connected({ status }: { status: SpotifyStatus }): React.JSX.Element {
  const [lists, setLists] = useState<SpotifyPlaylist[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [liked, setLiked] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = (): void => {
    void window.nusic.spotify.playlists({}).then((r) => {
      if (r.ok) setLists(r.value.playlists);
      else setError(r.error.messageKey);
    });
  };
  useEffect(load, []);
  const retry = (): void => {
    setError(null);
    load();
  };
  const count = picked.size + (liked && status.liked ? 1 : 0);
  const read = (): void => {
    setBusy(true);
    void window.nusic.commands
      .dispatch({
        id: 'spotify.read',
        args: { ids: [...picked], liked: liked && status.liked },
        origin: 'menu',
      })
      .then(() => {
        setBusy(false);
      });
  };
  return (
    <>
      <div className={styles.account}>
        <p className={styles.status}>{t('spotify.connectedAs', { user: status.user ?? '' })}</p>
        <Button
          onPress={() => {
            runCommand('spotify.disconnect', {});
          }}
        >
          {t('spotify.disconnect')}
        </Button>
      </div>
      <h3 className={styles.subheading}>{t('spotify.playlists')}</h3>
      <div
        className={styles.liked}
        data-ui="spotify-liked"
        data-state={status.liked ? 'on' : 'off'}
      >
        {status.liked ? (
          <Checkbox isSelected={liked} onChange={setLiked}>
            {t('spotify.liked')}
          </Checkbox>
        ) : (
          <>
            <span className={styles.likedText}>
              <span>{t('spotify.liked')}</span>
              <span className={styles.hint}>{t('spotify.likedHint')}</span>
            </span>
            <Button
              onPress={() => {
                void window.nusic.spotify.signIn({ liked: true }).then((r) => {
                  if (!r.ok) setError(r.error.messageKey);
                });
              }}
            >
              {t('spotify.allowLiked')}
            </Button>
          </>
        )}
      </div>
      {error && (
        <div className={styles.actions}>
          <p className={styles.error} role="alert">
            {t(error)}
          </p>
          {lists === null && <Button onPress={retry}>{t('spotify.retry')}</Button>}
        </div>
      )}
      {lists === null ? (
        error ? null : (
          <p className={styles.hint} role="status">
            {t('spotify.loading')}
          </p>
        )
      ) : lists.length === 0 ? (
        <p className={styles.hint}>{t('spotify.none')}</p>
      ) : (
        <Picker
          rows={lists.map((p) => ({
            id: p.id,
            name: p.name,
            meta: p.spotifyOwned
              ? t('spotify.ownedHint')
              : [
                  t('import.files.songs', { count: p.total }),
                  ...(p.owner ? [t('spotify.by', { owner: p.owner })] : []),
                ].join(' · '),
            disabled: p.spotifyOwned,
          }))}
          picked={picked}
          setPicked={setPicked}
          data-ui="spotify-playlists"
          ui="spotify-playlist"
          label={t('spotify.playlists')}
        />
      )}
      <div className={styles.actions}>
        <Button variant="primary" isDisabled={busy || count === 0} onPress={read}>
          {busy ? t('spotify.reading') : t('spotify.read', { count })}
        </Button>
      </div>
    </>
  );
}

/** A row in a playlist picker. */
export interface PickerRow {
  id: string;
  name: string;
  meta: string;
  /** Can't be read: shown, not pickable. */
  disabled: boolean;
}

/**
 * A playlist picker: up to 1,000 rows, so only those in view render. `data-ui` names the list,
 * `ui` a row.
 */
export function Picker({
  rows,
  picked,
  setPicked,
  'data-ui': list,
  ui,
  label,
}: {
  rows: PickerRow[];
  picked: ReadonlySet<string>;
  setPicked: (s: ReadonlySet<string>) => void;
  'data-ui': string;
  ui: string;
  label: string;
}): React.JSX.Element {
  const pane = useRef<HTMLDivElement>(null);
  const v = useVirtualizer({
    count: rows.length,
    getScrollElement: () => pane.current,
    estimateSize: () => ROW_H,
    overscan: 8,
  });
  return (
    <div ref={pane} className={styles.pane} data-ui={list} role="group" aria-label={label}>
      <div className={styles.sizer} style={{ height: v.getTotalSize() }}>
        {v.getVirtualItems().map((row) => {
          const p = rows[row.index];
          if (!p) return null;
          return (
            <div
              key={p.id}
              className={styles.row}
              data-ui={ui}
              data-state={p.disabled ? 'unreadable' : picked.has(p.id) ? 'picked' : 'idle'}
              style={{ transform: `translateY(${String(row.start)}px)` }}
            >
              <Checkbox
                isSelected={picked.has(p.id)}
                isDisabled={p.disabled}
                onChange={(on) => {
                  const next = new Set(picked);
                  if (on) next.add(p.id);
                  else next.delete(p.id);
                  setPicked(next);
                }}
              >
                <span className={styles.name}>
                  <span className={styles.ellipsis}>{p.name}</span>
                  <span className={`${styles.meta ?? ''} ${styles.ellipsis ?? ''}`}>{p.meta}</span>
                </span>
              </Checkbox>
            </div>
          );
        })}
      </div>
    </div>
  );
}
