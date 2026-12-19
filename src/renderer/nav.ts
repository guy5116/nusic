// The views `nav.go` reaches by name: the palette's "Go to" entries and bound keys show them.
import { t } from '../shared/i18n';
import { VIEWS } from './nav-views';

export { VIEWS };

/** "Go to Settings", or undefined for a view that isn't listed. */
export function goToTitle(view: unknown): string | undefined {
  const key = VIEWS.find(([path]) => path === view)?.[1];
  return key && t('palette.goTo', { view: t(key) });
}
