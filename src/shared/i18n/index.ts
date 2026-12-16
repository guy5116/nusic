// i18next instance shared by every process. UI code uses keys only (CLAUDE.md conventions).
import i18next from 'i18next';
import { APP_NAME } from '../constants';
import en from './en.json';

export const i18n = i18next.createInstance();
void i18n.init({
  lng: 'en',
  fallbackLng: 'en',
  resources: { en: { translation: en } },
  initAsync: false,
  // React escapes text itself; nothing is ever rendered as HTML. Strings name the app as {{app}}.
  interpolation: { escapeValue: false, defaultVariables: { app: APP_NAME } },
});

export function t(key: string, options: Record<string, unknown> = {}): string {
  return i18n.t(key, options);
}

export function hasKey(key: string): boolean {
  return i18n.exists(key);
}
