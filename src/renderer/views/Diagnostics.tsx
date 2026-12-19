import { useEffect, useState } from 'react';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { runCommand } from '../commands';
import { Button } from '../ui/controls';
import styles from './Diagnostics.module.css';
import { ToolDiagnostics } from './Tools';

type Data = RequestOutput<'diagnostics.get'>;

/** A size as the locale writes kilobytes or megabytes. */
export function bytes(n: number): string {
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
    const load = (): void => {
      void window.nusic.diagnostics.get({}).then((r) => {
        if (r.ok) setData(r.value);
      });
    };
    load();
    // Loudness analysis runs in the background; its progress refreshes while this is open.
    const timer = setInterval(load, 2000);
    return () => {
      clearInterval(timer);
    };
  }, []);
  if (!data) return <div className={styles.page} data-ui="diagnostics" />;
  const v = data.versions;
  const a = data.analysis;
  // [label key or, when a third item is present, the test id] → value [, literal label]
  const sections: [string, [string, string, string?][]][] = [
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
    [
      'diagnostics.library',
      [
        ['diagnostics.roots', String(data.library.roots)],
        ['diagnostics.watched', String(data.library.watched)],
        ['diagnostics.coversReady', String(data.library.covers.ready)],
        ['diagnostics.coversPending', String(data.library.covers.pending)],
        ['diagnostics.coversFailed', String(data.library.covers.failed)],
        // Roots rescanned on a timer, by folder name (never a full path).
        ...data.library.periodic.map((p, i): [string, string, string] => [
          `diagnostics.periodic.${String(i)}`,
          t(`diagnostics.periodicReason.${p.reason}`),
          p.name,
        ]),
      ],
    ],
    [
      'diagnostics.analysis',
      [
        ['diagnostics.analysisState', t(`diagnostics.analysisStates.${a.state}`)],
        ['diagnostics.analysisDone', String(a.done)],
        ['diagnostics.analysisPending', String(a.pending)],
        ['diagnostics.analysisFailed', String(a.failed)],
        [
          'diagnostics.analysisRunning',
          t('diagnostics.analysisRunningValue', { running: a.running, workers: a.workers }),
        ],
      ],
    ],
  ];
  const limitHit = data.library.periodic.some((p) => p.reason === 'limit');
  return (
    <div className={styles.page} data-ui="diagnostics">
      <div className={styles.top}>
        <h1 className={styles.title}>{t('diagnostics.title')}</h1>
        {/* Main builds it, redacted, onto the clipboard; this page never sees the text (§5.7). */}
        <Button
          onPress={() => {
            runCommand('diagnostics.copyReport', {});
          }}
        >
          {t('diagnostics.copyReport')}
        </Button>
      </div>
      {data.secrets.weak && (
        <p className={styles.warning} role="alert">
          {t('diagnostics.secretsWeak')}
        </p>
      )}
      {data.secrets.unreadable && (
        <div
          className={`${styles.warning} ${styles.warningBlock}`}
          role="alert"
          data-ui="secrets-unreadable"
        >
          <p className={styles.warningText}>{t('diagnostics.secretsUnreadable')}</p>
          <Button
            onPress={() => {
              runCommand('secrets.setAside', {});
            }}
          >
            {t('diagnostics.secretsSetAside')}
          </Button>
        </div>
      )}
      {limitHit && (
        <p className={styles.warning} role="alert">
          {t('diagnostics.watchLimit')}
        </p>
      )}
      {sections.map(([heading, rows]) => (
        <section key={heading} className={styles.section}>
          <h2 className={styles.heading}>{t(heading)}</h2>
          <dl className={styles.list}>
            {rows.map(([k, value, label]) => (
              <div key={k} className={styles.row}>
                <dt>{label ?? t(k)}</dt>
                <dd data-testid={k}>{value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <section className={styles.section} data-testid="diagnostics-tools">
        <h2 className={styles.heading}>{t('tools.title')}</h2>
        <ToolDiagnostics />
      </section>
      <section className={styles.section} data-ui="recent-errors">
        <h2 className={styles.heading}>{t('diagnostics.errors')}</h2>
        {data.errors.length > 0 ? (
          <pre className={styles.errors}>{data.errors.toReversed().join('\n')}</pre>
        ) : (
          <p className={styles.none}>{t('diagnostics.noErrors')}</p>
        )}
      </section>
    </div>
  );
}
