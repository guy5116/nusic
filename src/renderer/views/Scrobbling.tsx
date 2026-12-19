// Scrobbling (phase-4 §4.9, ADR-300): each service is off until the user connects it here with
// their own credentials, after reading what is sent. Credentials go straight to main, which keeps
// them in the secret store; this page never sees them again.
import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { ScrobbleService, ScrobbleState, ScrobbleStatus } from '../../shared/scrobble';
import { runCommand } from '../commands';
import { setSetting, useSetting } from '../stores/settings';
import { Button, Switch, TextField } from '../ui/controls';
import styles from './Scrobbling.module.css';

const HELP: Record<ScrobbleService, string> = {
  listenbrainz: 'https://listenbrainz.org/settings/',
  lastfm: 'https://www.last.fm/api/account/create',
};

/** The field the `scrobble.connect` command focuses. */
export const firstField = (s: ScrobbleService): string => `[data-ui="scrobble-${s}"] input`;

function SignIn({ service }: { service: ScrobbleService }): React.JSX.Element {
  const [token, setToken] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [secret, setSecret] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = (): void => {
    setBusy(true);
    setError(null);
    const input =
      service === 'listenbrainz'
        ? { service, token: token.trim() }
        : { service, apiKey: apiKey.trim(), secret: secret.trim() };
    void window.nusic.scrobble.signIn(input).then((r) => {
      setBusy(false);
      if (r.ok) {
        setToken('');
        setApiKey('');
        setSecret('');
      } else setError(r.error.messageKey);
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
      {service === 'listenbrainz' ? (
        <TextField
          label={t('scrobble.token')}
          type="password"
          autoComplete="off"
          value={token}
          onChange={setToken}
        />
      ) : (
        <>
          <TextField
            label={t('scrobble.apiKey')}
            autoComplete="off"
            value={apiKey}
            onChange={setApiKey}
          />
          <TextField
            label={t('scrobble.secret')}
            type="password"
            autoComplete="off"
            value={secret}
            onChange={setSecret}
          />
        </>
      )}
      <p className={styles.hint}>
        {t(`scrobble.${service}.help`)}{' '}
        {/* Opens in the browser through the window-open handler (openExternalSafe). */}
        <a className={styles.link} href={HELP[service]} target="_blank" rel="noreferrer">
          {t(`scrobble.${service}.helpLink`)}
        </a>
      </p>
      {error && (
        <p className={styles.error} role="alert">
          {t(error)}
        </p>
      )}
      <div>
        <Button variant="primary" type="submit" isDisabled={busy}>
          {t(`scrobble.${service}.connect`)}
        </Button>
      </div>
    </form>
  );
}

function Service({ s }: { s: ScrobbleState }): React.JSX.Element {
  const id = s.service;
  const on = useSetting(id === 'listenbrainz' ? 'scrobble.listenbrainz' : 'scrobble.lastfm');
  const disconnect = (): void => {
    runCommand('scrobble.disconnect', { service: id });
  };
  return (
    <section
      className={styles.card}
      aria-labelledby={`scrobble-${id}`}
      data-ui={`scrobble-${id}`}
      data-state={s.state}
    >
      <h2 id={`scrobble-${id}`} className={styles.name}>
        {t(`scrobble.${id}.name`)}
      </h2>
      <p className={styles.disclosure}>{t(`scrobble.${id}.sends`)}</p>
      {s.state === 'connected' || s.state === 'rejected' ? (
        <>
          <p className={styles.status}>
            {s.state === 'rejected'
              ? t(`scrobble.${id}.rejected`)
              : t('scrobble.connectedAs', { user: s.user ?? '' })}
          </p>
          {s.state === 'connected' && (
            <Switch
              isSelected={on}
              onChange={(v) => {
                setSetting(id === 'listenbrainz' ? 'scrobble.listenbrainz' : 'scrobble.lastfm', v);
              }}
            >
              {t(`set.scrobble${id === 'listenbrainz' ? 'Listenbrainz' : 'Lastfm'}.label`)}
            </Switch>
          )}
          <p className={styles.hint} data-ui="scrobble-pending">
            {s.pending > 0 ? t('scrobble.pending', { count: s.pending }) : t('scrobble.upToDate')}
            {s.problem && ` ${t(`scrobble.${id}.${s.problem}`)}`}
          </p>
          {s.state === 'rejected' && <SignIn service={id} />}
          <div>
            <Button onPress={disconnect}>{t('scrobble.disconnect')}</Button>
          </div>
        </>
      ) : s.state === 'waiting' ? (
        <>
          <p className={styles.status} role="status">
            {t('scrobble.lastfm.waiting')}
          </p>
          <div>
            <Button
              onPress={() => {
                runCommand('scrobble.cancelSignIn', {});
              }}
            >
              {t('scrobble.cancel')}
            </Button>
          </div>
        </>
      ) : (
        <SignIn service={id} />
      )}
    </section>
  );
}

export function Scrobbling(): React.JSX.Element {
  const [status, setStatus] = useState<ScrobbleStatus | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.scrobble.status({}).then((r) => {
      if (live && r.ok) setStatus(r.value);
    });
    const off = window.nusic.on('scrobble.changed', setStatus);
    return () => {
      live = false;
      off();
    };
  }, []);
  return (
    <div className={styles.view} data-ui="scrobbling">
      <h1 className={styles.heading}>{t('scrobble.title')}</h1>
      <p className={styles.intro}>{t('scrobble.intro')}</p>
      {status?.weakStorage && (
        <p className={styles.warning} role="note">
          {t('scrobble.weakStorage')}
        </p>
      )}
      {status?.secretsUnreadable && (
        <p className={styles.warning} role="note" data-ui="secrets-unreadable">
          {t('error.secrets.unreadable')}
        </p>
      )}
      {status?.services.map((s) => (
        <Service key={s.service} s={s} />
      ))}
    </div>
  );
}
