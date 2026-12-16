import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { NET_SERVICES, serviceFor, sourceOf } from './services';

describe('host registry', () => {
  // The net client's hosts must match services.md §1 exactly. Rows for yt-dlp traffic
  // (child processes, not the net client) are left out.
  it('mirrors services.md', () => {
    const doc = readFileSync(join(import.meta.dirname, '../../../docs/spec/services.md'), 'utf8');
    const table = doc.slice(doc.indexOf('## 1.'), doc.indexOf('## 2.'));
    const documented = new Set(
      table
        .split('\n')
        .filter((line) => line.startsWith('|') && !line.includes('yt-dlp'))
        .flatMap((line) => [...(line.split('|')[2] ?? '').matchAll(/`([^`]+)`/g)].map((m) => m[1])),
    );
    const registered = new Set(Object.values(NET_SERVICES).flatMap((s) => [...s.hosts]));
    expect([...registered].sort()).toEqual([...documented].sort());
  });

  it('matches hosts exactly and per purpose', () => {
    expect(serviceFor('archive.org', 'thumbnail')).toBe('thumbnails');
    expect(serviceFor('archive.org', 'cover-art')).toBe('coverArtArchive');
    expect(serviceFor('ia800.us.archive.org', 'cover-art')).toBeNull();
    expect(serviceFor('api.github.com', 'lyrics')).toBeNull();
    expect(serviceFor('API.GITHUB.COM', 'update-check')).toBeNull(); // the URL parser lowercases first
  });

  it.each([
    ['music.youtube.com', 'youtube-music'],
    ['www.youtube.com', 'youtube'],
    ['m.youtube.com', 'youtube'],
    ['youtu.be', 'youtube'],
    ['soundcloud.com', 'soundcloud'],
    ['artist.bandcamp.com', 'bandcamp'],
    ['archive.org', 'internet-archive'],
    ['evilyoutube.com', 'other'],
    ['youtube.com.evil.example', 'other'],
    ['www.youtube.com.', 'other'],
    ['xn--outube-vrf.com', 'other'],
  ])('classifies %s as %s', (host, source) => {
    expect(sourceOf(host)).toBe(source);
  });
});
