import { create } from 'zustand';
import type { DownloadJob } from '../../shared/downloads';

/** The one download of the 2.2 slice, as main last reported it (ADR-102). */
export const useDownload = create<{ job: DownloadJob | null }>()(() => ({ job: null }));

window.nusic.on('downloads.changed', (job) => {
  useDownload.setState({ job });
});
