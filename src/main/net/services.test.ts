import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { isStreaming, NET_SERVICES, serviceFor, sourceOf } from './services';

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
    expect(serviceFor('api.github.com', 'lyrics')).toBeNull();
  });

  // Cover Art Archive images and item thumbnails redirect to archive.org's data nodes (ADR-130).
  it('reaches archive.org data nodes for covers and thumbnails, and nothing like them', () => {
    expect(serviceFor('ia801600.us.archive.org', 'cover-art')).toBe('coverArtArchive');
    expect(serviceFor('dn710004.ca.archive.org', 'cover-art')).toBe('coverArtArchive');
    expect(serviceFor('ia800.us.archive.org', 'thumbnail')).toBe('thumbnails');
    for (const host of [
      'ia800.us.archive.org.evil.example',
      'evil.us.archive.org',
      'ia800.archive.org',
      'xia800.us.archive.org',
      'ia800.eu.archive.org',
    ])
      expect(serviceFor(host, 'cover-art')).toBeNull();
    expect(serviceFor('ia801600.us.archive.org', 'musicbrainz')).toBeNull();
    expect(serviceFor('ia801600.us.archive.org', 'tool-download')).toBeNull();
  });

  it('refuses hosts outside their purpose', () => {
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

  it.each([
    ['open.spotify.com', true],
    ['spotify.link', true],
    ['music.apple.com', true],
    ['listen.tidal.com', true],
    ['www.deezer.com', true],
    ['apple.com', false],
    ['notspotify.com', false],
    ['www.youtube.com', false],
  ])('%s is a streaming service: %s', (host, yes) => {
    expect(isStreaming(host)).toBe(yes);
  });
});
