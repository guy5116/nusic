// What the Downloads view lists and says (phase-2 §2.3), kept apart from React so it is tested
// without a window.
import { isTerminal, isWorking, type DownloadJob, type QueueState } from '../../shared/downloads';
import { t } from '../../shared/i18n';

export type Section = 'active' | 'queued' | 'history';
export type Item =
  | { kind: 'head'; section: Section; count: number }
  | { kind: 'job'; section: Section; job: DownloadJob };

/** Active and queued in queue order, then the history newest first; empty sections left out. */
export function listItems(jobs: Iterable<DownloadJob>, failedOnly: boolean): Item[] {
  const all = [...jobs];
  const byPosition = (a: DownloadJob, b: DownloadJob): number => a.position - b.position;
  const groups: [Section, DownloadJob[]][] = [
    ['active', all.filter((j) => isWorking(j.status)).sort(byPosition)],
    ['queued', all.filter((j) => j.status === 'queued').sort(byPosition)],
    [
      'history',
      all
        .filter((j) => isTerminal(j.status) && (!failedOnly || j.status === 'failed'))
        .sort((a, b) => b.updatedAt - a.updatedAt),
    ],
  ];
  return groups.flatMap(([section, list]): Item[] =>
    list.length === 0
      ? []
      : [
          { kind: 'head', section, count: list.length },
          ...list.map((job): Item => ({ kind: 'job', section, job })),
        ],
  );
}

/** "1 minute", "12 minutes", "3 hours 5 minutes": whole minutes, rounded up. */
export function duration(seconds: number): string {
  const total = Math.max(1, Math.ceil(seconds / 60));
  if (total < 60) return t('download.time.minutes', { count: total });
  const hours = t('download.time.hours', { count: Math.floor(total / 60) });
  const minutes = total % 60;
  return minutes === 0
    ? hours
    : t('download.time.hoursMinutes', {
        hours,
        minutes: t('download.time.minutes', { count: minutes }),
      });
}

/** The lines under the heading: why nothing moves, or how long it will take and why. */
export function queueLines(q: QueueState, clock: (ms: number) => string): string[] {
  const lines: string[] = [];
  if (q.paused) lines.push(t('download.view.paused'));
  if (q.offline) lines.push(t('download.view.offline'));
  const songs = q.sources.reduce((n, s) => n + s.queued + s.running, 0);
  if (songs === 0) return lines;
  if (!q.paused && !q.offline) {
    // Sites download side by side: the slowest with songs decides. A site paused by a look-up,
    // with nothing queued, is listed too (ADR-145) and must not lengthen the wait.
    const eta = Math.max(...q.sources.filter((s) => s.queued + s.running > 0).map((s) => s.etaS));
    lines.push(t('download.view.eta', { count: songs, time: duration(eta) }));
  }
  for (const s of q.sources)
    if (s.resumeAt !== null)
      lines.push(
        t('download.view.backoff', {
          site: t(`download.site.${s.bucket}`),
          time: clock(s.resumeAt),
        }),
      );
  lines.push(t('download.view.pacing', { hourly: q.hourly }));
  return lines;
}
