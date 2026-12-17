// Folders and portability (phase-5 §5.4): watch folders and the portable library (on Library
// folders), and the Sync and export view (device sync, the library manifest). Everything they show
// comes from `portability.state`; `portability.changed` says when to ask again. Folders and files
// are only ever chosen in main's native dialogs (ADR-032).
import { FolderPlusIcon, XIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import type { CommandArgs, CommandId } from '../../shared/commands';
import { t } from '../../shared/i18n';
import { SYNC_FORMATS, type PortabilityState } from '../../shared/portability';
import { usePlaylists } from '../stores/playlists';
import { setSetting, useSetting } from '../stores/settings';
import { Button, Checkbox, Choice, ProgressBar, Switch } from '../ui/controls';
import { bytes } from './Diagnostics';
import styles from './Portability.module.css';

/** The state, kept current, and a runner for commands that shows their failure. */
function usePortability(): {
  state: PortabilityState | null;
  error: string | null;
  run: <Id extends CommandId>(id: Id, args: CommandArgs<Id>) => void;
} {
  const [state, setState] = useState<PortabilityState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    void window.nusic.portability.state({}).then((r) => {
      if (r.ok) setState(r.value);
    });
  }, []);
  useEffect(() => {
    refresh();
    return window.nusic.on('portability.changed', refresh);
  }, [refresh]);
  const run = <Id extends CommandId>(id: Id, args: CommandArgs<Id>): void => {
    setError(null);
    void window.nusic.commands.dispatch({ id, args, origin: 'menu' }).then((r) => {
      if (!r.ok) setError(t(r.error.messageKey));
      refresh();
    });
  };
  return { state, error, run };
}

function ErrorLine({ error }: { error: string | null }): React.JSX.Element | null {
  return error ? (
    <p className={styles.error} role="alert">
      {error}
    </p>
  ) : null;
}

/** Watch folders and the songs they offer (ADR-340). */
export function WatchFolders(): React.JSX.Element {
  const { state, error, run } = usePortability();
  const watch = state?.watch;
  const waiting = watch?.offers.filter((o) => !o.importing) ?? [];
  return (
    <section className={styles.section} aria-labelledby="watch-heading" data-ui="watch-folders">
      <h2 id="watch-heading" className={styles.heading}>
        {t('watch.title')}
      </h2>
      <p className={styles.body}>{t('watch.body')}</p>
      {watch && watch.folders.length > 0 ? (
        <ul className={styles.rows}>
          {watch.folders.map((f) => (
            <li
              key={f.id}
              className={styles.row}
              data-ui="watch-folder"
              data-state={f.available ? (f.auto ? 'auto' : 'offer') : 'unavailable'}
            >
              <div className={styles.text}>
                <span className={styles.name}>{f.name}</span>
                <span className={styles.path}>{f.path}</span>
                {!f.available && <span className={styles.warn}>{t('watch.unavailable')}</span>}
              </div>
              <Switch
                isSelected={f.auto}
                onChange={(auto) => {
                  run('watch.setAuto', { id: f.id, auto });
                }}
              >
                {t('watch.auto')}
              </Switch>
              <Button
                variant="icon"
                aria-label={t('watch.remove', { name: f.name })}
                onPress={() => {
                  run('watch.removeFolder', { id: f.id });
                }}
              >
                <XIcon />
              </Button>
            </li>
          ))}
        </ul>
      ) : (
        <p className={styles.body}>{t('watch.none')}</p>
      )}
      {watch && watch.offers.length > 0 && (
        <div className={styles.offers} data-ui="watch-offers">
          <h3 className={styles.subheading}>
            {t('watch.offers')}
            <span className={styles.count}>{watch.waiting}</span>
          </h3>
          <ul className={styles.rows}>
            {watch.offers.map((o) => (
              <li
                key={o.id}
                className={styles.row}
                data-ui="watch-offer"
                data-state={o.importing ? 'importing' : 'offered'}
              >
                <div className={styles.text}>
                  <span className={styles.file}>{o.name}</span>
                  <span className={styles.meta}>
                    {o.importing
                      ? t('watch.importing')
                      : t('watch.offerMeta', {
                          folder: watch.folders.find((f) => f.id === o.folderId)?.name ?? '',
                          size: bytes(o.size),
                        })}
                  </span>
                </div>
                {!o.importing && (
                  <>
                    <Button
                      aria-label={t('watch.import', { name: o.name })}
                      onPress={() => {
                        run('watch.import', { ids: [o.id] });
                      }}
                    >
                      {t('watch.importOne')}
                    </Button>
                    <Button
                      variant="icon"
                      aria-label={t('watch.dismiss', { name: o.name })}
                      onPress={() => {
                        run('watch.dismiss', { ids: [o.id] });
                      }}
                    >
                      <XIcon />
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
          {watch.waiting > watch.offers.length && (
            <p className={styles.meta}>
              {t('library.folders.issuesMore', {
                shown: watch.offers.length,
                total: watch.waiting,
              })}
            </p>
          )}
          {waiting.length > 1 && (
            <div className={styles.actions}>
              <Button
                variant="primary"
                onPress={() => {
                  run('watch.import', {});
                }}
              >
                {t('watch.importAll')}
              </Button>
              <Button
                onPress={() => {
                  run('watch.dismiss', {});
                }}
              >
                {t('watch.dismissAll')}
              </Button>
            </div>
          )}
        </div>
      )}
      <ErrorLine error={error} />
      <div className={styles.actions}>
        <Button
          onPress={() => {
            run('watch.addFolder', {});
          }}
        >
          <FolderPlusIcon />
          {t('watch.add')}
        </Button>
      </div>
    </section>
  );
}

/** Which library this is, and the ways to a portable one (ADR-342). */
export function PortableLibrary(): React.JSX.Element {
  const { state, error, run } = usePortability();
  const p = state?.portable ?? null;
  return (
    <section
      className={styles.section}
      aria-labelledby="portable-heading"
      data-ui="portable-library"
      data-state={p ? (p.readOnly ? 'read-only' : p.network ? 'network' : 'portable') : 'local'}
    >
      <h2 id="portable-heading" className={styles.heading}>
        {t('portable.title')}
      </h2>
      {p ? (
        <>
          <p className={styles.body}>{t('portable.current', { name: p.name, path: p.path })}</p>
          {p.readOnly && <p className={styles.warnBox}>{t('portable.readOnly')}</p>}
          {p.network && <p className={styles.warnBox}>{t('portable.network')}</p>}
        </>
      ) : (
        <p className={styles.body}>{t('portable.body')}</p>
      )}
      <ErrorLine error={error} />
      <div className={styles.actions}>
        {p ? (
          <Button
            onPress={() => {
              run('library.useLocal', {});
            }}
          >
            {t('portable.useLocal')}
          </Button>
        ) : (
          <>
            <Button
              onPress={() => {
                run('library.createPortable', {});
              }}
            >
              {t('portable.create')}
            </Button>
            <Button
              onPress={() => {
                run('library.openPortable', {});
              }}
            >
              {t('portable.open')}
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

/** Sync and export: device sync (ADR-346) and the library manifest (ADR-348). */
export function SyncView(): React.JSX.Element {
  const { state, error, run } = usePortability();
  const playlists = usePlaylists((s) => s.list);
  const chosen = useSetting('sync.playlists');
  const format = useSetting('sync.format');
  const id3v23 = useSetting('sync.id3v23');
  const sync = state?.sync;
  const manifest = state?.manifest ?? null;
  const toggle = (id: number, on: boolean): void => {
    setSetting('sync.playlists', on ? [...chosen, id] : chosen.filter((x) => x !== id));
  };
  return (
    <div className={styles.page} data-ui="sync-view">
      <h1 className={styles.title}>{t('sync.title')}</h1>
      <ErrorLine error={error} />

      <section
        className={styles.section}
        aria-labelledby="sync-heading"
        data-ui="device-sync"
        data-state={sync?.running ? 'running' : 'idle'}
      >
        <h2 id="sync-heading" className={styles.heading}>
          {t('sync.device')}
        </h2>
        <p className={styles.body}>{t('sync.body')}</p>
        <div className={styles.field}>
          <span className={styles.label}>{t('sync.destination')}</span>
          <div className={styles.inline}>
            <span className={styles.path} data-ui="sync-destination">
              {sync?.destination ?? t('sync.noDestination')}
            </span>
            <Button
              onPress={() => {
                run('sync.chooseFolder', {});
              }}
            >
              {t('sync.choose')}
            </Button>
          </div>
        </div>
        <div className={styles.field}>
          <span className={styles.label} id="sync-playlists">
            {t('sync.playlists')}
          </span>
          {playlists.length > 0 ? (
            <ul className={styles.checks} aria-labelledby="sync-playlists">
              {playlists.map((p) => (
                <li key={p.id}>
                  <Checkbox
                    isSelected={chosen.includes(p.id)}
                    onChange={(on) => {
                      toggle(p.id, on);
                    }}
                  >
                    {p.name}
                  </Checkbox>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.body}>{t('sync.noPlaylists')}</p>
          )}
        </div>
        <Choice
          label={t('set.syncFormat.label')}
          description={t('set.syncFormat.desc')}
          value={format}
          options={SYNC_FORMATS.map((f) => ({ value: f, label: t(`settings.value.${f}`) }))}
          onChange={(v) => {
            setSetting('sync.format', v);
          }}
        />
        <Switch
          isSelected={id3v23}
          onChange={(on) => {
            setSetting('sync.id3v23', on);
          }}
        >
          {t('set.syncId3v23.label')}
        </Switch>
        {sync?.running ? (
          <div className={styles.progress}>
            <ProgressBar
              label={t('sync.progress', { done: sync.running.done, total: sync.running.total })}
              value={sync.running.done}
              max={Math.max(1, sync.running.total)}
            />
            <Button
              onPress={() => {
                run('sync.cancel', {});
              }}
            >
              {t('sync.cancel')}
            </Button>
          </div>
        ) : (
          <div className={styles.actions}>
            <Button
              variant="primary"
              isDisabled={chosen.length === 0}
              onPress={() => {
                run('sync.run', {});
              }}
            >
              {t('sync.run')}
            </Button>
          </div>
        )}
        {sync?.last && <p className={styles.meta}>{t('sync.last', sync.last)}</p>}
      </section>

      <section className={styles.section} aria-labelledby="manifest-heading" data-ui="manifest">
        <h2 id="manifest-heading" className={styles.heading}>
          {t('manifest.title')}
        </h2>
        <p className={styles.body}>{t('manifest.body')}</p>
        {manifest && (
          <div className={styles.card} data-ui="manifest-preview">
            <p>{t('manifest.preview', { file: manifest.file, count: manifest.tracks })}</p>
            <p>{t('manifest.lists', { count: manifest.playlists })}</p>
            {manifest.owned > 0 && <p>{t('manifest.owned', manifest)}</p>}
            <p>
              {manifest.toDownload > 0
                ? t('manifest.toDownload', {
                    count: manifest.toDownload,
                    hosts: manifest.hosts.join(', '),
                  })
                : t('manifest.nothing')}
            </p>
            <div className={styles.actions}>
              <Button
                variant="primary"
                onPress={() => {
                  run('manifest.rebuild', { token: manifest.token });
                }}
              >
                {t('manifest.rebuild')}
              </Button>
              <Button
                onPress={() => {
                  run('manifest.discard', {});
                }}
              >
                {t('manifest.discard')}
              </Button>
            </div>
          </div>
        )}
        <div className={styles.actions}>
          <Button
            onPress={() => {
              run('manifest.export', {});
            }}
          >
            {t('manifest.export')}
          </Button>
          <Button
            onPress={() => {
              run('manifest.open', {});
            }}
          >
            {t('manifest.open')}
          </Button>
        </div>
      </section>
    </div>
  );
}
