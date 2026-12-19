// Webamp's bundle carries Winamp's base skin, Nullsoft's bitmaps and cursors, as data URIs in its
// stylesheet. They aren't Webamp's to license under MIT, so Nusic ships none of them (ADR-497):
// this build step replaces each with nothing. A skin the user imports draws every window; a
// sprite it lacks shows blank.
import type { Plugin } from 'vite';

/** A 1×1 transparent PNG, for the two images Webamp's code loads by default. */
export const BLANK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HCAkAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';

export function stripBaseSkin(code: string): string {
  return code
    .replace(/url\(data:image\/png;base64,[A-Za-z0-9+/=]+\)/g, 'none')
    .replace(/url\(data:image\/x-win-bitmap;base64,[A-Za-z0-9+/=]+\), ?/g, '')
    .replace(/"data:image\/png;base64,[A-Za-z0-9+/=]+"/g, JSON.stringify(BLANK_PNG));
}

export function webampWithoutBaseSkin(): Plugin {
  return {
    name: 'nusic-webamp-without-base-skin',
    transform(code, id) {
      return /[\\/]node_modules[\\/]webamp[\\/]/.test(id)
        ? { code: stripBaseSkin(code), map: null }
        : null;
    },
  };
}
