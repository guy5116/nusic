// Butterchurn's build carries one photograph: `clouds2`, a texture some Milkdrop presets sample, a
// 2002 camera JPEG from MilkDrop's texture set whose author and terms are unknown. Like the presets
// (ADR-556), Nusic leaves it out (ADR-558): this build step swaps it for a blank 1×1 image.
import type { Plugin } from 'vite';

/** The 1×1 GIF butterchurn itself uses for its `empty` sampler. */
export const BLANK_GIF = 'data:image/gif;base64,R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=';

export const stripPhotos = (code: string): string =>
  code.replace(/(["'])data:image\/jpeg;base64,[A-Za-z0-9+/=]+\1/g, `$1${BLANK_GIF}$1`);

export function butterchurnWithoutPhotos(): Plugin {
  return {
    name: 'nusic-butterchurn-without-photos',
    transform(code, id) {
      return /[\\/]node_modules[\\/]butterchurn[\\/]/.test(id)
        ? { code: stripPhotos(code), map: null }
        : null;
    },
  };
}
