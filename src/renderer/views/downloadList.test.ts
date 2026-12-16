import { describe, expect, it } from 'vitest';
import type { DownloadJob, JobStatus, QueueState } from '../../shared/downloads';
import { duration, listItems, queueLines } from './downloadList';

const job = (id: string, status: JobStatus, position: number, updatedAt = 0): DownloadJob => ({
  id,
  url: `https://archive.org/details/${id}`,
  source: 'internet-archive',
  status,
  position,
  progress: null,
  speedBps: null,
  etaS: null,
  attempts: 0,
  title: null,
  artist: null,
  trackId: null,
  error: null,
  createdAt: 0,
  updatedAt,
});

describe('listItems', () => {
  const jobs = [
    job('q2', 'queued', 4),
    job('done', 'done', 1, 10),
    job('q1', 'queued', 3),
    job('run', 'downloading', 2),
    job('fail', 'failed', 0, 20),
  ];
  const shape = (failedOnly: boolean): string[] =>
    listItems(jobs, failedOnly).map((i) => (i.kind === 'head' ? `#${i.section}` : i.job.id));

  it('lists active and queued in queue order, then the newest history first', () => {
    expect(shape(false)).toEqual([
      '#active',
      'run',
      '#queued',
      'q1',
      'q2',
      '#history',
      'fail',
      'done',
    ]);
  });

  it('filters the history to failures, and leaves out empty sections', () => {
    expect(shape(true)).toEqual(['#active', 'run', '#queued', 'q1', 'q2', '#history', 'fail']);
    expect(listItems([job('d', 'done', 0)], true)).toEqual([]);
  });
});

describe('duration', () => {
  it.each([
    [0, '1 minute'],
    [59, '1 minute'],
    [61, '2 minutes'],
    [3600, '1 hour'],
    [3 * 3600 + 5 * 60, '3 hours 5 minutes'],
  ])('%i s reads "%s"', (s, text) => {
    expect(duration(s)).toBe(text);
  });
});

describe('queueLines', () => {
  const q = (o: Partial<QueueState> = {}): QueueState => ({
    paused: false,
    offline: false,
    hourly: 240,
    sources: [
      { bucket: 'youtube', queued: 150, running: 2, etaS: 50 * 60, resumeAt: null },
      { bucket: 'soundcloud', queued: 48, running: 0, etaS: 20 * 60, resumeAt: null },
    ],
    ...o,
  });

  it('gives the slowest site’s ETA for every song, and explains the pacing', () => {
    const [eta, pacing] = queueLines(q(), String);
    expect(eta).toBe('About 50 minutes for 200 songs.');
    expect(pacing).toContain('at most 240 requests an hour');
  });

  it('leaves a paused site with nothing queued out of the ETA', () => {
    const [eta] = queueLines(
      q({
        sources: [
          { bucket: 'youtube', queued: 0, running: 0, etaS: 2 * 3600, resumeAt: 5 },
          { bucket: 'soundcloud', queued: 3, running: 0, etaS: 2 * 60, resumeAt: null },
        ],
      }),
      String,
    );
    expect(eta).toBe('About 2 minutes for 3 songs.');
  });

  it('says why nothing moves, and when a site that asked to slow down resumes', () => {
    const lines = queueLines(
      q({
        paused: true,
        sources: [{ bucket: 'youtube', queued: 1, running: 0, etaS: 99, resumeAt: 5 }],
      }),
      () => '14:05',
    );
    expect(lines.slice(0, 2)).toEqual([
      'Downloads are paused.',
      expect.stringMatching(
        /^YouTube asked .+ to slow down\. Its downloads start again at 14:05\.$/,
      ),
    ]);
    expect(queueLines(q({ sources: [] }), String)).toEqual([]);
  });
});
