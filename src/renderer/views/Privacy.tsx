// Privacy and Network Activity (phase-5 §5.7, ADR-377, ADR-544): each integration and network
// service, what it sends and when it last did; whether import links may reach this network; and
// every exchange Nusic made, live from `net_log` (hosts only, never URLs), yt-dlp runs and
// Discord's local connection included.
import { useCallback, useEffect, useState } from 'react';
import { hasKey, t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { runCommand } from '../commands';
import { setSetting, useSetting } from '../stores/settings';
import { Button, Switch } from '../ui/controls';
import { formatDate } from '../ui/format';
import { bytes } from './Diagnostics';
import styles from './Portability.module.css';
import own from './Privacy.module.css';

type Data = RequestOutput<'privacy.get'>;

const when = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' });
const purpose = (p: string): string =>
  hasKey(`privacy.purpose.${p}`) ? t(`privacy.purpose.${p}`) : p;

export function Privacy(): React.JSX.Element {
  const [data, setData] = useState<Data | null>(null);
  const offline = useSetting('network.offline');
  const load = useCallback(() => {
    void window.nusic.privacy.get({}).then((r) => {
      if (r.ok) setData(r.value);
    });
  }, []);
  useEffect(() => {
    load();
    // Live: new exchanges show while the page is open.
    const timer = setInterval(load, 2000);
    return () => {
      clearInterval(timer);
    };
  }, [load]);
  return (
    <div className={styles.page} data-ui="privacy">
      <h1 className={styles.title}>{t('privacy.title')}</h1>
      <section className={styles.section}>
        <p className={styles.body}>{t('privacy.body')}</p>
        <Switch
          isSelected={offline}
          onChange={(on) => {
            setSetting('network.offline', on);
          }}
        >
          {t('set.offline.label')}
        </Switch>
      </section>

      <section className={styles.section} aria-labelledby="privacy-integrations">
        <h2 id="privacy-integrations" className={styles.heading}>
          {t('privacy.integrations')}
        </h2>
        <ul className={styles.rows}>
          {data?.integrations.map((i) => (
            <li
              key={i.id}
              className={styles.row}
              data-ui="privacy-integration"
              data-state={!i.available ? 'unavailable' : i.on ? 'on' : 'off'}
            >
              <div className={styles.text}>
                <span className={styles.name}>{t(i.nameKey)}</span>
                <span className={styles.meta}>{t(i.sendsKey)}</span>
                <span className={styles.meta}>
                  {i.lastUsed === null
                    ? t('privacy.neverUsed')
                    : t('privacy.lastUsed', { date: formatDate(when, i.lastUsed) })}
                </span>
              </div>
              <span className={own.state}>
                {t(!i.available ? 'privacy.unavailable' : i.on ? 'privacy.on' : 'privacy.off')}
              </span>
              <Button
                onPress={() => {
                  runCommand('nav.go', { view: `settings/integrations/${i.id}` });
                }}
              >
                {t('privacy.change')}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="privacy-online">
        <h2 id="privacy-online" className={styles.heading}>
          {t('privacy.online')}
        </h2>
        <ul className={styles.rows}>
          {data?.online.map((s) => (
            <li
              key={s.id}
              className={styles.row}
              data-ui="privacy-online"
              data-state={s.on ? 'on' : 'off'}
            >
              <div className={styles.text}>
                <span className={styles.name}>{t(s.nameKey)}</span>
                <span className={styles.meta}>{t(s.sendsKey)}</span>
                <span className={styles.meta}>
                  {s.lastUsed === null
                    ? t('privacy.neverUsed')
                    : t('privacy.lastUsed', { date: formatDate(when, s.lastUsed) })}
                </span>
              </div>
              <span className={own.state}>{t(s.on ? 'privacy.on' : 'privacy.off')}</span>
              <Button
                onPress={() => {
                  runCommand('nav.go', { view: s.view });
                }}
              >
                {t('privacy.change')}
              </Button>
            </li>
          ))}
        </ul>
      </section>

      <section className={styles.section} aria-labelledby="privacy-local" data-ui="local-sources">
        <h2 id="privacy-local" className={styles.heading}>
          {t('set.allowLocalSources.label')}
        </h2>
        <p className={styles.body}>{t('set.allowLocalSources.desc')}</p>
        {data && (
          <Switch
            isSelected={data.localSources}
            onChange={(on) => {
              // Turning them on asks natively first; the page shows what main decided.
              void window.nusic.commands
                .dispatch({ id: 'network.setLocalSources', args: { on }, origin: 'menu' })
                .then(load);
            }}
          >
            {t('privacy.localSources.switch')}
          </Switch>
        )}
      </section>

      <section className={styles.section} aria-labelledby="privacy-services">
        <h2 id="privacy-services" className={styles.heading}>
          {t('privacy.services')}
        </h2>
        <p className={styles.body}>{t('privacy.servicesBody')}</p>
        {data && data.services.length > 0 ? (
          <table className={own.table} data-ui="privacy-services">
            <thead>
              <tr>
                <th scope="col">{t('privacy.host')}</th>
                <th scope="col">{t('privacy.purpose.label')}</th>
                <th scope="col">{t('privacy.last')}</th>
                <th scope="col" className={own.num}>
                  {t('privacy.count')}
                </th>
                <th scope="col" className={own.num}>
                  {t('privacy.sent')}
                </th>
                <th scope="col" className={own.num}>
                  {t('privacy.received')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.services.map((s) => (
                <tr key={`${s.host} ${s.purpose}`}>
                  <td className={own.host}>{s.host}</td>
                  <td>{purpose(s.purpose)}</td>
                  <td>{formatDate(when, s.last)}</td>
                  <td className={own.num}>{s.count}</td>
                  <td className={own.num}>{bytes(s.bytesOut)}</td>
                  <td className={own.num}>{bytes(s.bytesIn)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : (
          <p className={styles.body}>{t('privacy.none')}</p>
        )}
      </section>

      <section className={styles.section} aria-labelledby="privacy-activity">
        <h2 id="privacy-activity" className={styles.heading}>
          {t('privacy.activity')}
        </h2>
        <p className={styles.body}>{t('privacy.activityBody')}</p>
        {data && data.activity.length > 0 && (
          <table className={own.table} data-ui="network-activity">
            <thead>
              <tr>
                <th scope="col">{t('privacy.time')}</th>
                <th scope="col">{t('privacy.host')}</th>
                <th scope="col">{t('privacy.purpose.label')}</th>
                <th scope="col" className={own.num}>
                  {t('privacy.sent')}
                </th>
                <th scope="col" className={own.num}>
                  {t('privacy.received')}
                </th>
                <th scope="col" className={own.num}>
                  {t('privacy.status')}
                </th>
              </tr>
            </thead>
            <tbody>
              {data.activity.map((r) => (
                <tr key={r.id}>
                  <td>{formatDate(when, r.at)}</td>
                  <td className={own.host}>{r.host}</td>
                  <td>{purpose(r.purpose)}</td>
                  <td className={own.num}>{bytes(r.bytesOut)}</td>
                  <td className={own.num}>{bytes(r.bytesIn)}</td>
                  <td className={own.num}>{r.status ?? '–'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  );
}
