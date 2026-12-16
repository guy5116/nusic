import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import styles from './Diagnostics.module.css';

type Data = RequestOutput<'diagnostics.get'>;

function bytes(n: number): string {
  const [value, unit] = n < 1024 * 1024 ? [n / 1024, 'kilobyte'] : [n / 1024 / 1024, 'megabyte'];
  return new Intl.NumberFormat(undefined, {
    style: 'unit',
    unit,
    maximumFractionDigits: 1,
  }).format(value);
}

export function Diagnostics(): React.JSX.Element {
  const [data, setData] = useState<Data | null>(null);
  useEffect(() => {
    void window.nusic.diagnostics.get({}).then((r) => {
      if (r.ok) setData(r.value);
    });
  }, []);
  if (!data) return <div className={styles.page} data-ui="diagnostics" />;
  const v = data.versions;
  const sections: [string, [string, string][]][] = [
    [
      'diagnostics.versions',
      [
        ['diagnostics.app', v.version],
        ['diagnostics.electron', v.electron],
        ['diagnostics.chrome', v.chrome],
        ['diagnostics.node', v.node],
        ['diagnostics.platform', v.platform],
        ['diagnostics.flavor', v.flavor],
      ],
    ],
    ['diagnostics.storage', [['diagnostics.secretsBackend', data.secrets.backend]]],
    [
      'diagnostics.database',
      [
        ['diagnostics.schema', String(data.db.schemaVersion)],
        ['diagnostics.minApp', data.db.minAppVersion],
        ['diagnostics.tracks', String(data.db.tracks)],
        ['diagnostics.albums', String(data.db.albums)],
        ['diagnostics.artists', String(data.db.artists)],
        ['diagnostics.size', bytes(data.db.sizeBytes)],
        ['diagnostics.journal', data.db.journalMode],
        ['diagnostics.backups', String(data.db.backups)],
      ],
    ],
  ];
  return (
    <div className={styles.page} data-ui="diagnostics">
      <h1 className={styles.title}>{t('diagnostics.title')}</h1>
      {data.secrets.weak && (
        <p className={styles.warning} role="alert">
          {t('diagnostics.secretsWeak')}
        </p>
      )}
      {sections.map(([heading, rows]) => (
        <section key={heading} className={styles.section}>
          <h2 className={styles.heading}>{t(heading)}</h2>
          <dl className={styles.list}>
            {rows.map(([k, value]) => (
              <div key={k} className={styles.row}>
                <dt>{t(k)}</dt>
                <dd data-testid={k}>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
    </div>
  );
}
