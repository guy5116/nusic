import { useCallback, useEffect, useState } from 'react';
import { APP_NAME, REPO_URL, TAGLINE } from '../../shared/constants';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { useSetting } from '../stores/settings';
import { MARK_URL } from '../ui/brand';
import { Button, Dialog, List, ListItem, ProgressBar } from '../ui/controls';
import styles from './About.module.css';

type Info = RequestOutput<'app.info'>;
type Notices = RequestOutput<'about.licenses'>;
type Updates = RequestOutput<'updates.get'>;

/**
 * Whether a newer version exists (phase-5 §5.7): checked daily, or now; never for packages. An
 * AppImage or NSIS install downloads it and offers Restart to update (ADR-521, ADR-523).
 */
function UpdateStatus(): React.JSX.Element | null {
  const [view, setView] = useState<Updates | null>(null);
  const [checking, setChecking] = useState(false);
  const offline = useSetting('network.offline');
  const load = useCallback(() => {
    void window.nusic.updates.get({}).then((r) => {
      if (r.ok) setView(r.value);
    });
  }, []);
  useEffect(load, [load]);
  // While it downloads, the share is read again every second.
  useEffect(() => {
    if (view?.progress == null) return;
    const id = setTimeout(load, 1000);
    return () => {
      clearTimeout(id);
    };
  }, [view, load]);
  if (!view) return null;
  const run = (id: 'app.checkForUpdates' | 'app.openReleasePage' | 'app.installUpdate'): void => {
    setChecking(id === 'app.checkForUpdates');
    void window.nusic.commands.dispatch({ id, args: {}, origin: 'menu' }).then(() => {
      setChecking(false);
      load();
    });
  };
  const fixed = view.kind === 'package' || view.kind === 'dev';
  const state = fixed
    ? view.kind
    : view.ready
      ? 'ready'
      : view.progress !== null
        ? 'downloading'
        : view.latest !== null
          ? 'available'
          : 'current';
  const percent = Math.round((view.progress ?? 0) * 100);
  const status =
    state === 'package' || state === 'dev'
      ? t(`about.updates.${state}`)
      : state === 'ready' || state === 'downloading' || state === 'available'
        ? t(`about.updates.${state}`, { version: view.latest, percent })
        : view.lastCheck !== null
          ? t('about.updates.current', {
              date: new Date(view.lastCheck).toLocaleDateString(undefined, { dateStyle: 'medium' }),
            })
          : t('about.updates.never');
  return (
    <div className={styles.updates} data-ui="update-status" data-state={state}>
      <p className={styles.meta}>{status}</p>
      {state === 'downloading' && (
        <ProgressBar value={percent} label={t('about.updates.downloadingLabel')} />
      )}
      {!fixed && (
        <div className={styles.actions}>
          {state === 'ready' && (
            <Button
              variant="primary"
              onPress={() => {
                run('app.installUpdate');
              }}
            >
              {t('about.updates.restart')}
            </Button>
          )}
          {state === 'available' && (
            <Button
              variant="primary"
              onPress={() => {
                run('app.openReleasePage');
              }}
            >
              {t('about.updates.open')}
            </Button>
          )}
          <Button
            isDisabled={offline || checking}
            onPress={() => {
              run('app.checkForUpdates');
            }}
          >
            {t(checking ? 'about.updates.checking' : 'about.updates.check')}
          </Button>
        </div>
      )}
    </div>
  );
}

export function About(): React.JSX.Element {
  const [info, setInfo] = useState<Info | null>(null);
  const [notices, setNotices] = useState<Notices | null>(null);
  const [open, setOpen] = useState<Notices['packages'][number] | null>(null);
  useEffect(() => {
    void window.nusic.app.info({}).then((r) => {
      if (r.ok) setInfo(r.value);
    });
    void window.nusic.about.licenses({}).then((r) => {
      if (r.ok) setNotices(r.value);
    });
  }, []);
  return (
    <div className={styles.page} data-ui="about">
      <header className={styles.head}>
        <img className={styles.mark} src={MARK_URL} alt="" />
        <h1 className={styles.name}>{APP_NAME}</h1>
        <p className={styles.tagline}>{TAGLINE}</p>
        {info && (
          <p className={styles.meta}>
            {t('about.version', { version: info.version })}
            <br />
            {t('about.runtime', { electron: info.electron, chrome: info.chrome })}
          </p>
        )}
        <UpdateStatus />
        {/* Opens in the browser through the window-open handler (openExternalSafe). */}
        <a className={styles.link} href={REPO_URL} target="_blank" rel="noreferrer">
          {t('about.source')}
        </a>
      </header>
      <section className={styles.notices} aria-labelledby="third-party">
        <h2 id="third-party" className={styles.heading}>
          {t('about.thirdParty')}
        </h2>
        <p className={styles.body}>{t('about.thirdPartyBody')}</p>
        {notices && (
          <List
            aria-labelledby="third-party"
            items={notices.packages}
            onAction={(key) => {
              setOpen(notices.packages.find((p) => p.name === key) ?? null);
            }}
          >
            {(p) => (
              <ListItem id={p.name} textValue={p.name}>
                <span className={styles.pkg}>{p.name}</span>
                <span className={styles.version}>{p.version}</span>
                <span className={styles.license}>{p.license}</span>
              </ListItem>
            )}
          </List>
        )}
        <p className={styles.body}>{t('about.chromium')}</p>
      </section>
      <Dialog
        isOpen={open !== null}
        onClose={() => {
          setOpen(null);
        }}
        title={open?.name ?? ''}
        ui="license-text"
      >
        <pre className={styles.text}>{open && notices?.texts[open.text]}</pre>
      </Dialog>
    </div>
  );
}
