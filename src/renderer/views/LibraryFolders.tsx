// Library folders (phase-1 §1.1): add and remove roots, watch scan progress, and see every file
// that could not be imported and why.
import { ArrowClockwiseIcon, FolderPlusIcon, XIcon } from '@phosphor-icons/react';
import { useCallback, useEffect, useState } from 'react';
import { ListLayout, Virtualizer } from 'react-aria-components';
import type { CommandArgs, CommandId } from '../../shared/commands';
import { t } from '../../shared/i18n';
import type { RequestOutput } from '../../shared/ipc/contract';
import { Button, List, ListItem, ProgressBar } from '../ui/controls';
import { PortableLibrary, WatchFolders } from './Portability';
import styles from './LibraryFolders.module.css';

type Roots = RequestOutput<'library.roots'>;
type Root = Roots['roots'][number];
type Issues = RequestOutput<'library.issues'>;
const ISSUES_SHOWN = 500;

function status(r: Root): string {
  if (r.scan?.phase === 'walking') return t('library.folders.walking');
  if (r.scan?.phase === 'parsing')
    return t('library.folders.parsing', { done: r.scan.done, total: r.scan.total });
  if (!r.available) return t('library.folders.unavailable');
  if (r.scanFailed) return t('library.folders.scanFailed');
  if (r.watch === 'periodic' && r.watchReason)
    return t(`library.folders.periodic.${r.watchReason}`);
  if (r.watchReason === 'setting') return t('library.folders.manual');
  return r.watch === 'native' ? t('library.folders.watching') : '';
}

type Run = <Id extends CommandId>(id: Id, args: CommandArgs<Id>) => void;

function RootRow({ root, run }: { root: Root; run: Run }): React.JSX.Element {
  const scanning = root.scan !== null;
  const state = scanning
    ? 'scanning'
    : !root.available
      ? 'unavailable'
      : root.scanFailed
        ? 'failed'
        : 'idle';
  const warn = !root.available || root.scanFailed;
  return (
    <li className={styles.root} data-ui="library-root" data-state={state}>
      <div className={styles.rootText}>
        <div className={styles.rootName}>
          {root.name}
          <span className={styles.badge}>{t(`library.folders.mode.${root.mode}`)}</span>
        </div>
        <div className={styles.rootPath}>{root.path}</div>
        <div className={styles.rootMeta}>
          <span data-testid="root-count">{t('library.folders.songs', { count: root.tracks })}</span>
          {root.missing > 0 && <span>{t('library.folders.missing', { count: root.missing })}</span>}
          <span className={warn ? styles.warn : undefined}>{status(root)}</span>
        </div>
        {scanning && (
          <ProgressBar
            label={status(root)}
            {...(root.scan?.phase === 'parsing' && root.scan.total > 0
              ? { value: root.scan.done, max: root.scan.total }
              : {})}
          />
        )}
      </div>
      <div className={styles.rootActions}>
        {root.removed > 0 && (
          // Songs removed from the library stay out of scans until brought back here (ADR-200).
          <Button
            aria-label={t('library.folders.addBackLabel', {
              count: root.removed,
              name: root.name,
            })}
            data-ui="library-root-add-back"
            onPress={() => {
              run('library.addBackRemoved', { rootId: root.id });
            }}
          >
            {t('library.folders.addBack', { count: root.removed })}
          </Button>
        )}
        <Button
          variant="icon"
          aria-label={t('library.folders.rescan', { name: root.name })}
          isDisabled={scanning}
          onPress={() => {
            run('library.rescan', { rootId: root.id });
          }}
        >
          <ArrowClockwiseIcon />
        </Button>
        <Button
          variant="icon"
          aria-label={t('library.folders.remove', { name: root.name })}
          onPress={() => {
            run('library.removeFolder', { rootId: root.id });
          }}
        >
          <XIcon />
        </Button>
      </div>
    </li>
  );
}

/**
 * The library's folders, kept current, and a way to run folder commands with their errors shown;
 * `after` runs once each command is done.
 */
function useRoots(after?: () => void): { roots: Roots | null; error: string | null; run: Run } {
  const [roots, setRoots] = useState<Roots | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = useCallback(() => {
    void window.nusic.library.roots({}).then((r) => {
      if (r.ok) setRoots(r.value);
    });
  }, []);
  useEffect(() => {
    refresh();
    const offScan = window.nusic.on('library.scan', refresh);
    const offChanged = window.nusic.on('library.changed', refresh);
    const offTools = window.nusic.on('tools.changed', refresh);
    return () => {
      offScan();
      offChanged();
      offTools();
    };
  }, [refresh]);
  const run: Run = (id, args) => {
    setError(null);
    void window.nusic.commands.dispatch({ id, args, origin: 'menu' }).then((r) => {
      if (!r.ok) setError(t(r.error.messageKey));
      refresh();
      after?.();
    });
  };
  return { roots, error, run };
}

/** The folder list and its Add buttons: the top of this page, and onboarding's folders step. */
function Folders({ roots, error, run }: ReturnType<typeof useRoots>): React.JSX.Element {
  return (
    <>
      {roots && roots.roots.length > 0 ? (
        <ul className={styles.roots} aria-label={t('library.folders.title')}>
          {roots.roots.map((r) => (
            <RootRow key={r.id} root={r} run={run} />
          ))}
        </ul>
      ) : (
        <p className={styles.none}>{t('library.folders.none')}</p>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
      <div className={styles.actions}>
        <Button
          variant="primary"
          onPress={() => {
            run('library.addFolder', { mode: 'watched' });
          }}
        >
          <FolderPlusIcon />
          {t('library.folders.add')}
        </Button>
        {roots && !roots.hasManaged && (
          <Button
            onPress={() => {
              run('library.addFolder', { mode: 'managed' });
            }}
          >
            {t('library.folders.addManaged')}
          </Button>
        )}
      </div>
      {roots && !roots.hasManaged && (
        <p className={styles.hint}>{t('library.folders.addManagedHint')}</p>
      )}
    </>
  );
}

/** Onboarding's folders step (phase-7 §7.6). */
export function FolderSetup(): React.JSX.Element {
  return <Folders {...useRoots()} />;
}

export function LibraryFolders(): React.JSX.Element {
  const [issues, setIssues] = useState<Issues | null>(null);
  const refreshIssues = useCallback(() => {
    void window.nusic.library.issues({ offset: 0, limit: ISSUES_SHOWN }).then((r) => {
      if (r.ok) setIssues(r.value);
    });
  }, []);
  const folders = useRoots(refreshIssues);
  const { roots } = folders;

  useEffect(() => {
    refreshIssues();
    const offScan = window.nusic.on('library.scan', (p) => {
      if (p.phase === 'done') refreshIssues();
    });
    // ffmpeg came or went: tracks that need it to play are listed, or no longer (ADR-257).
    const offTools = window.nusic.on('tools.changed', refreshIssues);
    return () => {
      offScan();
      offTools();
    };
  }, [refreshIssues]);

  return (
    <div className={styles.page} data-ui="library-folders">
      <header className={styles.head}>
        <h1 className={styles.title}>{t('library.folders.title')}</h1>
        <p className={styles.body}>{t('library.folders.body')}</p>
      </header>

      <Folders {...folders} />

      <WatchFolders />
      <PortableLibrary />

      <section className={styles.issues} aria-labelledby="issues-heading" data-ui="scan-issues">
        <h2 id="issues-heading" className={styles.heading}>
          {t('library.folders.issues')}
          {issues && issues.total > 0 && <span className={styles.count}>{issues.total}</span>}
        </h2>
        {issues && issues.total > 0 ? (
          <>
            <p className={styles.body}>{t('library.folders.issuesBody')}</p>
            <Virtualizer layout={ListLayout} layoutOptions={{ rowSize: 36 }}>
              <List aria-labelledby="issues-heading" items={issues.rows} dependencies={[roots]}>
                {(row) => (
                  <ListItem id={`${String(row.rootId)}:${row.path}`} textValue={row.path}>
                    <span className={styles.issuePath}>
                      {/* With several folders, say which one the file is in. */}
                      {roots && roots.roots.length > 1 && (
                        <span className={styles.issueRoot}>
                          {roots.roots.find((r) => r.id === row.rootId)?.name}
                        </span>
                      )}
                      {row.path}
                    </span>
                    <span className={styles.issueReason}>{t(`library.issue.${row.reason}`)}</span>
                  </ListItem>
                )}
              </List>
            </Virtualizer>
            {issues.total > issues.rows.length && (
              <p className={styles.body}>
                {t('library.folders.issuesMore', {
                  shown: issues.rows.length,
                  total: issues.total,
                })}
              </p>
            )}
          </>
        ) : (
          <p className={styles.body}>{t('library.folders.noIssues')}</p>
        )}
      </section>
    </div>
  );
}
