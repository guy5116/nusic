// LRCLIB's client (ADR-283): the query, what a record's lyrics are, and requests kept apart.
import { describe, expect, it, vi } from 'vitest';
import { ok } from '../../shared/result';
import type { NetError } from '../net/client';
import { createLrclib, lrclibUrl, recordLyrics } from './lrclib';

const q = { title: 'Ünder & Over', artist: 'A/B', album: null, durationMs: 0 };

describe('LRCLIB', () => {
  it('asks /api/get by title and artist, with album and length when it has them', () => {
    expect(lrclibUrl(q)).toBe(
      'https://lrclib.net/api/get?track_name=%C3%9Cnder+%26+Over&artist_name=A%2FB',
    );
    const url = new URL(lrclibUrl({ ...q, album: 'X', durationMs: 3_600_400 }));
    expect(url.searchParams.get('album_name')).toBe('X');
    expect(url.searchParams.get('duration')).toBe('3600');
    // Outside the API's 1–3600 s: left out.
    expect(new URL(lrclibUrl({ ...q, durationMs: 3_601_000 })).searchParams.has('duration')).toBe(
      false,
    );
  });

  it('reads synced lyrics first, plain ones next, and nothing of an instrumental', () => {
    const r = { id: 1, plainLyrics: 'Words', syncedLyrics: '[00:01.50]Timed' };
    expect(recordLyrics(r)).toEqual({ synced: true, lines: [{ ms: 1500, text: 'Timed' }] });
    expect(recordLyrics({ ...r, syncedLyrics: null })).toEqual({
      synced: false,
      lines: [{ ms: null, text: 'Words' }],
    });
    expect(recordLyrics({ ...r, syncedLyrics: '' })?.synced).toBe(false);
    expect(recordLyrics({ ...r, instrumental: true })).toBeNull();
    expect(recordLyrics({ id: 1 })).toBeNull();
  });

  it('keeps requests 500 ms apart, and takes a 404 as none', async () => {
    let clock = 0;
    const sleep = vi.fn((ms: number) => {
      clock += ms;
      return Promise.resolve();
    });
    const notFound: { ok: false; error: NetError } = {
      ok: false,
      error: { code: 'NET_STATUS', messageKey: 'x', status: 404 },
    };
    const json = vi.fn(() => Promise.resolve(notFound));
    const l = createLrclib({ http: { json }, now: () => clock, sleep });
    expect(await l.get(q)).toEqual(ok(null));
    expect(await l.get(q)).toEqual(ok(null));
    expect(sleep.mock.calls).toEqual([[500]]);
    json.mockResolvedValueOnce({ ok: false, error: { code: 'NET_FAILED', messageKey: 'x' } });
    expect((await l.get(q)).ok).toBe(false);
  });
});
