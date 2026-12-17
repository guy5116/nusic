// Other import sources (phase-3 §3.5, ADR-190 to ADR-196), on the Import playlists page beside
// Spotify's card. YouTube Music opens the import sheet (yt-dlp downloads its songs directly);
// Apple Music and iTunes are their exported files; Deezer, Last.fm and ListenBrainz are read
// through their APIs into an import draft. Last.fm and ListenBrainz use the connections made on
// the Scrobbling page. Each card says what it sends, and where; only the ListenBrainz listing is
// sent without a click, once the account is connected (ADR-194).
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { ScrobbleService, ScrobbleStatus } from '../../shared/scrobble';
import {
  deezerPlaylistId,
  type ImportSource,
  type ListenBrainzPlaylist,
} from '../../shared/sources';
import { runCommand } from '../commands';
import { Button, TextField } from '../ui/controls';
import styles from './Spotify.module.css';
import { Picker } from './Spotify';

/** The card `import.fromSource` opens. */
export const sourceCard = (s: ImportSource): string => `[data-ui="source-${s}"]`;

/** Runs a command and resolves once main has answered it. */
const run = (id: 'import.deezer' | 'import.lastfmLoved' | 'import.listenbrainz', args: unknown) =>
  window.nusic.commands.dispatch({ id, args, origin: 'menu' });

function Card({
  source,
  state,
  title,
  children,
}: {
  source: ImportSource;
  state: string;
  title: string;
  children: React.ReactNode;
}): React.JSX.Element {
  return (
    <section
      className={styles.card}
      data-ui={`source-${source}`}
      data-state={state}
      aria-labelledby={`source-${source}-title`}
    >
      <h2 id={`source-${source}-title`} className={styles.title}>
        {title}
      </h2>
      {children}
    </section>
  );
}

export function SourceCards({ className }: { className: string }): React.JSX.Element {
  const [scrobble, setScrobble] = useState<ScrobbleStatus | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.scrobble.status({}).then((r) => {
      if (live && r.ok) setScrobble(r.value);
    });
    const off = window.nusic.on('scrobble.changed', setScrobble);
    return () => {
      live = false;
      off();
    };
  }, []);
  /** The account a service is connected with, refused or not; null when it isn't. */
  const user = (s: ScrobbleService): string | null => {
    const v = scrobble?.services.find((x) => x.service === s);
    return v && (v.state === 'connected' || v.state === 'rejected') ? v.user : null;
  };
  return (
    <div className={className}>
      <Card source="youtube-music" state="idle" title={t('sources.youtubeMusic.title')}>
        <p className={styles.text}>{t('sources.youtubeMusic.text')}</p>
        <div className={styles.actions}>
          <Button
            onPress={() => {
              runCommand('import.openSheet', {});
            }}
          >
            {t('sources.youtubeMusic.paste')}
          </Button>
        </div>
      </Card>
      <Card source="apple" state="idle" title={t('sources.apple.title')}>
        <p className={styles.text}>{t('sources.apple.text')}</p>
        <div className={styles.actions}>
          <Button
            onPress={() => {
              runCommand('import.chooseFile', {});
            }}
          >
            {t('sources.apple.choose')}
          </Button>
        </div>
      </Card>
      <Deezer />
      <LastFm user={user('lastfm')} />
      <ListenBrainz user={user('listenbrainz')} />
    </div>
  );
}

function Deezer(): React.JSX.Element {
  const [link, setLink] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = (): void => {
    if (deezerPlaylistId(link) === null) {
      setError('error.sources.deezerLink');
      return;
    }
    setBusy(true);
    setError(null);
    // A failure arrives as a notice from main.
    void run('import.deezer', { link: link.trim() }).then((r) => {
      setBusy(false);
      if (r.ok) setLink('');
    });
  };
  return (
    <Card source="deezer" state={busy ? 'reading' : 'idle'} title={t('sources.deezer.title')}>
      <p className={styles.text}>{t('sources.deezer.text')}</p>
      <form
        className={styles.form}
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <TextField
          label={t('sources.deezer.link')}
          placeholder={t('sources.deezer.placeholder')}
          autoComplete="off"
          spellCheck="false"
          value={link}
          onChange={setLink}
          maxLength={2000}
          data-ui="source-deezer-link"
        />
        {error && (
          <p className={styles.error} role="alert">
            {t(error)}
          </p>
        )}
        <p className={styles.hint}>{t('sources.deezer.sends')}</p>
        <div className={styles.actions}>
          <Button variant="primary" type="submit" isDisabled={busy || link.trim() === ''}>
            {t('sources.deezer.read')}
          </Button>
        </div>
      </form>
    </Card>
  );
}

/** Not connected: where to connect, and that connecting there turns scrobbling on. */
function NotConnected({ service }: { service: ScrobbleService }): React.JSX.Element {
  return (
    <>
      <p className={styles.text}>{t(`sources.${service}.off`)}</p>
      <p className={styles.hint}>{t('sources.scrobbleNote')}</p>
      <div className={styles.actions}>
        <Button
          onPress={() => {
            runCommand('scrobble.connect', { service });
          }}
        >
          {t(`sources.${service}.connect`)}
        </Button>
      </div>
    </>
  );
}

function LastFm({ user }: { user: string | null }): React.JSX.Element {
  const [busy, setBusy] = useState(false);
  return (
    <Card
      source="lastfm"
      state={user === null ? 'off' : busy ? 'reading' : 'connected'}
      title={t('sources.lastfm.title')}
    >
      {user === null ? (
        <NotConnected service="lastfm" />
      ) : (
        <>
          <p className={styles.text}>{t('sources.lastfm.connected', { user })}</p>
          <p className={styles.hint}>{t('sources.lastfm.sends')}</p>
          <div className={styles.actions}>
            <Button
              variant="primary"
              isDisabled={busy}
              onPress={() => {
                setBusy(true);
                void run('import.lastfmLoved', {}).then(() => {
                  setBusy(false);
                });
              }}
            >
              {t('sources.lastfm.read')}
            </Button>
          </div>
        </>
      )}
    </Card>
  );
}

function ListenBrainz({ user }: { user: string | null }): React.JSX.Element {
  return (
    <Card
      source="listenbrainz"
      state={user === null ? 'off' : 'connected'}
      title={t('sources.listenbrainz.title')}
    >
      {user === null ? (
        <NotConnected service="listenbrainz" />
      ) : (
        <Playlists key={user} user={user} />
      )}
    </Card>
  );
}

function Playlists({ user }: { user: string }): React.JSX.Element {
  const [lists, setLists] = useState<ListenBrainzPlaylist[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const load = (): void => {
    void window.nusic.listenbrainz.playlists({}).then((r) => {
      if (r.ok) setLists(r.value.playlists);
      else setError(r.error.messageKey);
    });
  };
  useEffect(load, []);
  const retry = (): void => {
    setError(null);
    load();
  };
  return (
    <>
      <p className={styles.status}>{t('sources.listenbrainz.connected', { user })}</p>
      <p className={styles.hint}>{t('sources.listenbrainz.sends')}</p>
      {error && (
        <div className={styles.actions}>
          <p className={styles.error} role="alert">
            {t(error)}
          </p>
          {lists === null && <Button onPress={retry}>{t('sources.listenbrainz.retry')}</Button>}
        </div>
      )}
      {lists === null ? (
        error ? null : (
          <p className={styles.hint} role="status">
            {t('sources.listenbrainz.loading')}
          </p>
        )
      ) : lists.length === 0 ? (
        <p className={styles.hint}>{t('sources.listenbrainz.none')}</p>
      ) : (
        <Picker
          rows={lists.map((p) => ({
            id: p.id,
            name: p.name,
            // The user's own need no byline.
            meta:
              p.createdFor && p.creator
                ? t('sources.listenbrainz.madeFor', { creator: p.creator })
                : '',
            disabled: false,
          }))}
          picked={picked}
          setPicked={setPicked}
          data-ui="listenbrainz-playlists"
          ui="listenbrainz-playlist"
          label={t('sources.listenbrainz.title')}
        />
      )}
      <div className={styles.actions}>
        <Button
          variant="primary"
          isDisabled={busy || picked.size === 0}
          onPress={() => {
            setBusy(true);
            void run('import.listenbrainz', { ids: [...picked] }).then(() => {
              setBusy(false);
            });
          }}
        >
          {busy
            ? t('sources.listenbrainz.reading')
            : t('sources.listenbrainz.read', { count: picked.size })}
        </Button>
      </div>
    </>
  );
}
