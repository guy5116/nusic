// Where a downloaded song came from (phase-3 §3.6): its source link, the import that found it
// with its match score, the tool's version and the date. Open source and Find a better source are
// commands; Download again puts the link in the import sheet to be looked up (ADR-217).
import { useEffect, useState } from 'react';
import { i18n, t } from '../../shared/i18n';
import type { Provenance } from '../../shared/linked';
import { runCommand } from '../commands';
import { addLinks } from '../stores/imports';
import { useUi } from '../stores/ui';
import { Button, Dialog } from '../ui/controls';
import styles from './SourceDialog.module.css';

const date = new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium', timeStyle: 'short' });

export function SourceDialog(): React.JSX.Element {
  const id = useUi((s) => s.sourceId);
  const close = (): void => {
    useUi.getState().showSource(null);
  };
  return (
    <Dialog isOpen={id !== null} onClose={close} title={t('provenance.title')} ui="source-dialog">
      {id !== null && <Sources id={id} close={close} />}
    </Dialog>
  );
}

function Sources({ id, close }: { id: number; close: () => void }): React.JSX.Element | null {
  const [data, setData] = useState<{ sources: Provenance[]; query: string } | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.tracks.provenance({ id }).then((r) => {
      if (live && r.ok) setData(r.value);
    });
    return () => {
      live = false;
    };
  }, [id]);
  if (!data) return null;
  const first = data.sources.find((s) => s.url !== null);
  return (
    <div className={styles.body}>
      {data.sources.length === 0 ? (
        <p className={styles.none}>{t('provenance.none')}</p>
      ) : (
        data.sources.map((s, i) => (
          <dl key={`${s.site}:${String(i)}`} className={styles.facts} data-ui="source-facts">
            <dt>{t('provenance.source')}</dt>
            <dd className={styles.url}>{s.url ?? t('provenance.unknown')}</dd>
            <dt>{t('provenance.import')}</dt>
            <dd>{s.importName ?? t('provenance.direct')}</dd>
            {s.score !== null && (
              <>
                <dt>{t('provenance.score')}</dt>
                <dd>{t('provenance.scoreValue', { score: Math.round(s.score * 100) })}</dd>
              </>
            )}
            <dt>{t('provenance.tool')}</dt>
            <dd>
              {s.toolVersion === null
                ? t('provenance.unknown')
                : t('provenance.toolValue', { version: s.toolVersion })}
            </dd>
            <dt>{t('provenance.date')}</dt>
            <dd>
              {s.downloadedAt === null ? t('provenance.unknown') : date.format(s.downloadedAt)}
            </dd>
          </dl>
        ))
      )}
      <div className={styles.buttons}>
        {first?.url && (
          <>
            <Button
              onPress={() => {
                runCommand('track.openSource', { trackId: id });
              }}
            >
              {t('provenance.open')}
            </Button>
            <Button
              onPress={() => {
                if (first.url) addLinks([first.url], 'typed');
                close();
                useUi.getState().openImport();
              }}
            >
              {t('provenance.again')}
            </Button>
          </>
        )}
        <Button
          onPress={() => {
            close();
            runCommand('find.open', { query: data.query });
          }}
        >
          {t('provenance.better')}
        </Button>
        <Button variant="primary" onPress={close}>
          {t('provenance.close')}
        </Button>
      </div>
    </div>
  );
}
