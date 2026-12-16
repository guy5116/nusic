// The download queue as main last reported it (phase-2 §2.3): every job, and the queue's pause,
// offline state and pacing. Loaded once, then kept current by `downloads.changed` and
// `downloads.queue`, which carry only what changed.
import { create } from 'zustand';
import type { DownloadJob, QueueState } from '../../shared/downloads';

interface DownloadsStore {
  jobs: ReadonlyMap<string, DownloadJob>;
  queue: QueueState | null;
}

export const useDownloads = create<DownloadsStore>()(() => ({ jobs: new Map(), queue: null }));

window.nusic.on('downloads.changed', ({ jobs }) => {
  useDownloads.setState((s) => {
    const next = new Map(s.jobs);
    for (const j of jobs) next.set(j.id, j);
    return { jobs: next };
  });
});
window.nusic.on('downloads.queue', (queue) => {
  useDownloads.setState({ queue });
});
// Events that arrive before this answer are older than it: IPC keeps main's order.
void window.nusic.downloads.list({}).then((r) => {
  if (r.ok)
    useDownloads.setState({
      jobs: new Map(r.value.jobs.map((j) => [j.id, j])),
      queue: r.value.queue,
    });
});

/** The newest job, which the import sheet shows. */
export const useNewestJob = (): DownloadJob | null =>
  useDownloads((s) => {
    let newest: DownloadJob | null = null;
    for (const j of s.jobs.values()) if (!newest || j.createdAt >= newest.createdAt) newest = j;
    return newest;
  });
