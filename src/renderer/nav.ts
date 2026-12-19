// The views `nav.go` reaches by name: the palette's "Go to" entries and bound keys show them.
import { t } from '../shared/i18n';

export const VIEWS: readonly [path: string, titleKey: string][] = [
  ['songs', 'nav.songs'],
  ['albums', 'nav.albums'],
  ['artists', 'nav.artists'],
  ['genres', 'nav.genres'],
  ['folder-tree', 'nav.folderTree'],
  ['recent', 'nav.recent'],
  ['stats', 'nav.stats'],
  ['rewind', 'nav.rewind'],
  ['downloads', 'nav.downloads'],
  ['imports', 'import.files.title'],
  ['review', 'review.title'],
  ['doctor', 'nav.doctor'],
  ['folders', 'nav.folders'],
  ['sync', 'nav.sync'],
  ['tools', 'nav.tools'],
  ['backups', 'nav.backups'],
  ['privacy', 'nav.privacy'],
  ['diagnostics', 'nav.diagnostics'],
  ['sound', 'nav.sound'],
  ['scrobbling', 'nav.scrobbling'],
  ['remote', 'nav.remote'],
  ['settings', 'nav.settings'],
  ['shortcuts', 'nav.shortcuts'],
  ['about', 'nav.about'],
];

/** "Go to Settings", or undefined for a view that isn't listed. */
export function goToTitle(view: unknown): string | undefined {
  const key = VIEWS.find(([path]) => path === view)?.[1];
  return key && t('palette.goTo', { view: t(key) });
}
