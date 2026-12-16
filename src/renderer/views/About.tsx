import { useEffect, useState } from 'react';
import { APP_NAME, REPO_URL, TAGLINE } from '../../shared/constants';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { Dialog, List, ListItem } from '../ui/controls';
import styles from './About.module.css';

type Info = RequestOutput<'app.info'>;
type Notices = RequestOutput<'about.licenses'>;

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
        <h1 className={styles.name}>{APP_NAME}</h1>
        <p className={styles.tagline}>{TAGLINE}</p>
        {info && (
          <p className={styles.meta}>
            {t('about.version', { version: info.version })}
            <br />
            {t('about.runtime', { electron: info.electron, chrome: info.chrome })}
          </p>
        )}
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
