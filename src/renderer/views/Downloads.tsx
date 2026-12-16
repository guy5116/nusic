// The Downloads view (phase-2 §2.3): what is downloading, the queue (drag or "Move to top" to
// reorder) and the history, with an honest ETA and why downloads are paced. Every button runs a
// command. The list is virtualized against the content sheet; the history keeps 1000 jobs.
import { DotsSixVerticalIcon } from '@phosphor-icons/react';
import { useVirtualizer } from '@tanstack/react-virtual';
import { useMemo, useRef, useState, type DragEvent } from 'react';
import {
  bucketOf,
  canCancel,
  fixesFor,
  isWorking,
  type DownloadJob,
  type Fix,
} from '../../shared/downloads';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { useDownloads } from '../stores/downloads';
import { setSetting } from '../stores/settings';
import { Button, Dialog, ProgressBar, Switch } from '../ui/controls';
import { useScrollElement, useScrollMargin } from '../ui/scroll';
import { duration, listItems, queueLines } from './downloadList';
import styles from './Downloads.module.css';

const JOB_TYPE = 'application/x-nusic-download';
const clock = (ms: number): string =>
  new Date(ms).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const speed = new Intl.NumberFormat(undefined, {
  style: 'unit',
  unit: 'megabyte',
  maximumFractionDigits: 1,
});

export function Downloads(): React.JSX.Element {
  const jobs = useDownloads((s) => s.jobs);
  const queue = useDownloads((s) => s.queue);
  const [failedOnly, setFailedOnly] = useState(false);
  const items = useMemo(() => listItems(jobs.values(), failedOnly), [jobs, failedOnly]);
  const queuedIds = useMemo(
    () => items.flatMap((i) => (i.kind === 'job' && i.section === 'queued' ? [i.job.id] : [])),
    [items],
  );
  const anyFailed = useMemo(() => [...jobs.values()].some((j) => j.status === 'failed'), [jobs]);
  const lines = queue ? queueLines(queue, clock) : [];

  const body = useRef<HTMLDivElement>(null);
  const scroll = useScrollElement();
  const margin = useScrollMargin(body);
  const v = useVirtualizer({
    count: items.length,
    getScrollElement: () => scroll,
    estimateSize: (i) => (items[i]?.kind === 'head' ? 48 : 72),
    getItemKey: (i) => {
      const it = items[i];
      return it?.kind === 'job' ? it.job.id : `#${it?.section ?? String(i)}`;
    },
    overscan: 8,
    scrollMargin: margin,
  });

  // Dragging a queued row: the line shows where it goes; dropping moves it there.
  const [drop, setDrop] = useState<{ id: string; after: boolean } | null>(null);
  const target = (e: DragEvent): { id: string; after: boolean } | null => {
    const row = (e.target as HTMLElement).closest<HTMLElement>('[data-queued]');
    const id = row?.dataset.queued;
    if (!row || id === undefined || !e.dataTransfer.types.includes(JOB_TYPE)) return null;
    const box = row.getBoundingClientRect();
    return { id, after: e.clientY > box.top + box.height / 2 };
  };

  return (
    <div className={styles.view} data-ui="downloads">
      <header className={styles.head}>
        <h1 className={styles.heading}>{t('download.view.title')}</h1>
        <Switch isSelected={failedOnly} onChange={setFailedOnly}>
          {t('download.view.failedOnly')}
        </Switch>
        <Button
          isDisabled={!anyFailed}
          onPress={() => {
            runCommand('downloads.retryFailed', {});
          }}
        >
          {t('download.view.retryFailed')}
        </Button>
        {queue?.paused ? (
          <Button
            variant="primary"
            onPress={() => {
              runCommand('downloads.resume', {});
            }}
          >
            {t('download.view.resume')}
          </Button>
        ) : (
          <Button
            onPress={() => {
              runCommand('downloads.pause', {});
            }}
          >
            {t('download.view.pause')}
          </Button>
        )}
      </header>
      {lines.length > 0 && (
        <div className={styles.pacing} data-ui="download-pacing" aria-live="polite">
          {lines.map((l) => (
            <p key={l}>{l}</p>
          ))}
        </div>
      )}
      {items.length === 0 && <p className={styles.empty}>{t('download.view.empty')}</p>}
      <div
        ref={body}
        className={styles.list}
        style={{ height: v.getTotalSize() }}
        onDragOver={(e) => {
          const at = target(e);
          if (!at) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          setDrop((d) => (d?.id === at.id && d.after === at.after ? d : at));
        }}
        onDragLeave={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrop(null);
        }}
        onDrop={(e) => {
          const at = target(e);
          const id = e.dataTransfer.getData(JOB_TYPE);
          setDrop(null);
          if (!at || !id || id === at.id) return;
          e.preventDefault();
          const i = queuedIds.indexOf(at.id);
          const before = at.after ? (queuedIds[i + 1] ?? null) : at.id;
          if (before !== id) runCommand('downloads.move', { id, before });
        }}
      >
        {v.getVirtualItems().map((row) => {
          const item = items[row.index];
          if (!item) return null;
          return (
            <div
              key={row.key}
              ref={v.measureElement}
              data-index={row.index}
              className={styles.slot}
              style={{ transform: `translateY(${String(row.start - margin)}px)` }}
            >
              {item.kind === 'head' ? (
                <h2 className={styles.sectionTitle}>
                  {t(`download.view.${item.section}`)}
                  <span className={styles.count}>{item.count}</span>
                </h2>
              ) : (
                <JobRow
                  job={item.job}
                  queue={
                    item.section === 'queued'
                      ? {
                          first: queuedIds[0] ?? null,
                          drop: drop?.id === item.job.id ? (drop.after ? 'after' : 'before') : null,
                        }
                      : null
                  }
                />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/** One job with what can be done with it. Also the import sheet's view of its newest job. */
export function JobRow({
  job,
  queue = null,
  announce = false,
  away,
}: {
  job: DownloadJob;
  /** In the queue: the first queued job, and the drop line drawn on this row. */
  queue?: { first: string | null; drop: 'before' | 'after' | null } | null;
  /**
   * Screen readers hear its stage changes and errors (the import sheet's one job). Never in the
   * list: virtualized rows remount on scroll, and every history error would be read out.
   */
  announce?: boolean;
  /** A fix opened another view: the import sheet gets out of the way. */
  away?: () => void;
}): React.JSX.Element {
  const [remember, setRemember] = useState(false);
  const working = isWorking(job.status);
  const retry =
    job.status === 'failed' || job.status === 'canceled'
      ? () => {
          runCommand('downloads.retry', { id: job.id });
        }
      : null;
  // A queued job's error is one main is already dealing with: it waits, or retries by itself.
  const code = job.status === 'failed' || job.status === 'queued' ? (job.error?.code ?? '') : '';
  const lookalike = job.error?.code === 'LOOKALIKE';
  const answer = (anyway: boolean): void => {
    if (lookalike && remember) setSetting('downloads.lookalikes', anyway ? 'download' : 'skip');
    runCommand(anyway ? 'downloads.retry' : 'downloads.cancel', { id: job.id });
  };
  // Speed and time left change twice a second: shown, never announced.
  const detail = [
    job.status === 'downloading' && job.speedBps !== null
      ? t('download.speed', { speed: speed.format(job.speedBps / 1e6) })
      : null,
    job.status === 'downloading' && job.etaS !== null
      ? t('download.view.timeLeft', { time: duration(job.etaS) })
      : null,
  ].filter((x) => x !== null);

  return (
    <div
      className={styles.row}
      data-ui="download-row"
      data-state={job.status}
      data-drop={queue?.drop ?? undefined}
      {...(queue ? { 'data-queued': job.id } : {})}
      draggable={queue !== null}
      onDragStart={(e) => {
        e.dataTransfer.setData(JOB_TYPE, job.id);
        e.dataTransfer.setData('text/plain', job.title ?? job.url);
        e.dataTransfer.effectAllowed = 'move';
      }}
    >
      {queue && (
        <span className={styles.grip} title={t('download.drag')} aria-hidden>
          <DotsSixVerticalIcon />
        </span>
      )}
      <div className={styles.text}>
        <p className={styles.title}>{job.title ?? job.url}</p>
        <p className={styles.meta}>
          {[job.artist, t(`download.site.${job.source}`)].filter(Boolean).join(' · ')}
        </p>
        <p className={styles.stage}>
          <span aria-live={announce ? 'polite' : undefined}>
            {t(`download.stage.${job.status}`)}
          </span>
          {detail.map((d) => ` · ${d}`).join('')}
        </p>
        {job.error && (
          <p
            className={styles.error}
            role={announce && job.status !== 'queued' ? 'alert' : undefined}
            data-ui="download-error"
          >
            {t(job.error.messageKey)}
          </p>
        )}
        <FixHint code={code} source={job.source} />
        {working && (
          <ProgressBar
            label={t('download.progress')}
            {...(job.status === 'downloading' && job.progress !== null
              ? { value: job.progress * 100 }
              : {})}
          />
        )}
        {lookalike && job.status === 'needs_review' && (
          <Switch isSelected={remember} onChange={setRemember}>
            {t('download.remember')}
          </Switch>
        )}
      </div>
      <div className={styles.actions}>
        {job.status === 'done' && job.trackId !== null && (
          <Button
            variant="primary"
            onPress={() => {
              runCommand('playback.playTrack', { trackId: job.trackId ?? 0 });
            }}
          >
            {t('download.play')}
          </Button>
        )}
        {(job.status === 'needs_review' || job.status === 'skipped_duplicate') && (
          <Button
            variant="primary"
            onPress={() => {
              answer(true);
            }}
          >
            {t('download.downloadAnyway')}
          </Button>
        )}
        {job.status === 'needs_review' && (
          <Button
            onPress={() => {
              answer(false);
            }}
          >
            {t('download.skip')}
          </Button>
        )}
        <FixButtons code={code} retry={retry} {...(away ? { away } : {})} />
        {queue && queue.first !== job.id && (
          <Button
            onPress={() => {
              runCommand('downloads.move', { id: job.id, before: queue.first });
            }}
          >
            {t('download.moveTop')}
          </Button>
        )}
        {canCancel(job.status) && job.status !== 'needs_review' && (
          <Button
            onPress={() => {
              runCommand('downloads.cancel', { id: job.id });
            }}
          >
            {t('download.cancel')}
          </Button>
        )}
        {/* A queued job with an error is waiting out a pause or a retry: its log says why. */}
        {!working && (job.status !== 'queued' || job.error !== null) && (
          <>
            {/* Opens in the browser through the window-open handler (openExternalSafe). */}
            <a className={styles.link} href={job.url} target="_blank" rel="noreferrer">
              {t('download.openSource')}
            </a>
            <Details of={{ id: job.id }} />
          </>
        )}
      </div>
    </div>
  );
}

/**
 * The buttons that fix an error (phase-2 §2.7, ytdlp-runner.md §6), the table's first the main
 * one; each runs a command. `retry` is what trying again means where it is shown (a download's
 * retry, a card's new look-up), offered even when the table has nothing better; null where it
 * can't be. A fix main applies by itself (wait, skip) is a hint instead (ADR-145).
 */
export function FixButtons({
  code,
  retry,
  retryKey = 'download.retry',
  away,
}: {
  code: string;
  retry: (() => void) | null;
  retryKey?: string;
  /** After a button opened another view: the import sheet gets out of the way. */
  away?: () => void;
}): React.JSX.Element {
  const go = (view: string) => (): void => {
    runCommand('nav.go', { view });
    away?.();
  };
  const press: Partial<Record<Fix, () => void>> = {
    ...(retry ? { retry, raiseLimit: retry } : {}),
    update: () => {
      runCommand('tools.update', { tool: 'yt-dlp' });
    },
    tools: go('tools'),
    diagnostics: go('diagnostics'),
    folders: go('folders'),
  };
  const table = fixesFor(code);
  const fixes = table.filter((f) => press[f]);
  if (retry && !fixes.includes('retry') && !fixes.includes('raiseLimit')) fixes.push('retry');
  return (
    <>
      {fixes.map((f, i) => (
        <Button
          key={f}
          variant={i === 0 && table.includes(f) ? 'primary' : 'quiet'}
          onPress={() => press[f]?.()}
        >
          {t(f === 'retry' ? retryKey : `download.fix.${f}`)}
        </Button>
      ))}
    </>
  );
}

/**
 * What main does by itself about an error: waits out the site's pause, or leaves it be. On an
 * import card nothing retries by itself, so it says when looking up again can work.
 */
export function FixHint({
  code,
  source,
  card = false,
  className = styles.hint,
}: {
  code: string;
  source: string;
  card?: boolean;
  className?: string | undefined;
}): React.JSX.Element | null {
  const queue = useDownloads((s) => s.queue);
  const fixes = fixesFor(code);
  if (fixes.includes('wait')) {
    const bucket = bucketOf(source);
    const at = queue?.sources.find((s) => s.bucket === bucket)?.resumeAt;
    if (at === undefined || at === null) return null;
    return (
      <p className={className} data-ui="fix-hint" data-state="wait">
        {t(card ? 'import.card.waitHint' : 'download.fix.waitHint', {
          site: t(`download.site.${bucket}`),
          time: clock(at),
        })}
      </p>
    );
  }
  return fixes.includes('skip') && !card ? (
    <p className={className} data-ui="fix-hint" data-state="skip">
      {t('download.fix.skipHint')}
    </p>
  ) : null;
}

/**
 * "Details": the raw tool log, as text, and "Copy debug report", which main puts on the clipboard
 * (phase-2 §2.7). For a job by its id, or a failed look-up by its link.
 */
export function Details({ of }: { of: { id: string } | { link: string } }): React.JSX.Element {
  const [log, setLog] = useState<string[] | null>(null);
  return (
    <>
      <Button
        onPress={() => {
          void window.nusic.downloads.log(of).then((r) => {
            setLog(r.ok ? r.value.lines : []);
          });
        }}
      >
        {t('download.details')}
      </Button>
      <Dialog
        isOpen={log !== null}
        onClose={() => {
          setLog(null);
        }}
        title={t('download.details')}
        ui="download-log"
      >
        {log?.length ? (
          <pre className={styles.log}>{log.join('\n')}</pre>
        ) : (
          <p className={styles.empty}>{t('download.noLog')}</p>
        )}
        <div className={styles.dialogActions}>
          <Button
            onPress={() => {
              runCommand('downloads.copyReport', of);
            }}
          >
            {t('download.copyReport')}
          </Button>
        </div>
      </Dialog>
    </>
  );
}
