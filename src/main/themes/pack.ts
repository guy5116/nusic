// `.nusictheme` packs (phase-6 §6.2, security.md §7, ADR-391): a zip of `theme.json`, an optional
// `custom.css` and images, at the top level. Everything is checked before the theme is used:
// the zip's size, entry count, expanded size, paths and entry types; each file name against the
// allowlist; the theme against ThemeFileSchema; images by their headers; text for script.
import { readdir, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { imageSize } from '../../shared/image-size';
import { err, ok, type Result } from '../../shared/result';
import { cssProblem } from '../../shared/theme/css';
import { ThemeFileSchema, type ThemeFile } from '../../shared/theme/theme';
import { extractZip, listZip, type ZipLimits } from '../tools/zip';
import { moves } from './still';

/** security.md §7. */
export const PACK_LIMITS = {
  packBytes: 20 * 1024 ** 2,
  entries: 200,
  expandedBytes: 60 * 1024 ** 2,
  imageSide: 8192,
} as const;

const ZIP: ZipLimits = {
  entries: PACK_LIMITS.entries,
  totalBytes: PACK_LIMITS.expandedBytes,
  fileBytes: PACK_LIMITS.expandedBytes,
};

export const THEME_JSON = 'theme.json';
export const CUSTOM_CSS = 'custom.css';
/** Every file a pack may hold, all at the top level: the theme, its stylesheet, images. */
const PACK_FILE = /^(theme\.json|custom\.css|[a-z0-9][a-z0-9_-]{0,63}\.(png|jpg|webp|svg))$/;

/** Why a pack was refused; each has `error.themePack.<reason>`. */
export type PackProblem =
  'size' | 'archive' | 'path' | 'link' | 'type' | 'theme' | 'script' | 'image' | 'motion';

const refuse = (reason: PackProblem): Result<never> =>
  err('THEME_PACK_INVALID', `error.themePack.${reason}`, reason);

/** What the zip reader's refusals mean to a theme author. */
function zipProblem(detail: string | undefined): PackProblem {
  if (detail === 'too many entries' || detail === 'too large') return 'size';
  if (detail === 'unsafe path' || detail === 'entry name' || detail === 'unsafe target')
    return 'path';
  if (detail === 'symlink' || detail === 'special file') return 'link';
  return 'archive';
}

/**
 * Script in an SVG or in CSS. Images are only ever drawn as CSS images, where none of this runs;
 * refusing it anyway keeps a pack plain data. The checks are on the text, so they also refuse
 * what could spell script another way: SVG elements with a namespace prefix (`<s:script>`), the
 * XHTML namespace, character references (`jav&#x61;script:`), and CSS escapes (`@\69mport`).
 * A pack writes characters as themselves. CSS gets the user stylesheet's check (`cssProblem`).
 */
const SVG_SCRIPT = new RegExp(
  [
    // Any prefix, in any script: XML names aren't ASCII only.
    /<(?:[^\s<>/:"'=]+:)?(?:script|foreignobject|iframe|embed|object|handler|listener)[\s/>]/,
    /[\s"':]on[a-z]+\s*=/, // event handlers
    /script\s*:/, // javascript:, vbscript:
    /&#/,
    /www\.w3\.org\/1999\/xhtml/,
  ]
    .map((r) => r.source)
    .join('|'),
  'i',
);
/**
 * An SVG that refers to anything outside itself (ADR-548): an `href` or `src` (with any prefix,
 * `<?xml-stylesheet?>` included) whose value isn't a `#fragment`, a CSS `url()` that isn't one,
 * `image()` or `image-set()`, `@import`, and backslashes, which could escape any of those in a
 * `<style>`. Drawn as a CSS image, Chromium loads none of it anyway; this keeps the file plain.
 */
const SVG_REMOTE = new RegExp(
  [
    // The spaces are inside the lookaheads, so no backtracking can skip one.
    // Any attribute ending so, whatever its prefix.
    /(?:href|src)\s*=(?!\s*["']\s*#)/,
    /url\s*\((?!\s*["']?\s*#)/,
    /image(?:-set)?\s*\(/,
    /@import/,
    /\\/,
  ]
    .map((r) => r.source)
    .join('|'),
  'i',
);
/** Each image type's signature, so a file is the type its name says (a GIF is none of them). */
const MAGIC: Record<string, (b: Buffer) => boolean> = {
  png: (b) =>
    b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  jpg: (b) => b.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff])),
  webp: (b) => b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP',
};

/** The files a theme uses: theme.json, its stylesheet and its assets. */
export function filesOf(theme: ThemeFile): string[] {
  return [
    THEME_JSON,
    ...(theme.css ? [CUSTOM_CSS] : []),
    ...Object.values(theme.assets ?? {}).filter((f): f is string => f !== undefined),
  ];
}

/**
 * Checks `archive` and extracts it into `dest` (a new, empty folder), keeping only the files
 * the theme uses. On failure `dest` may hold some files; the caller removes it.
 */
export async function readPack(archive: string, dest: string): Promise<Result<ThemeFile>> {
  try {
    if ((await stat(archive)).size > PACK_LIMITS.packBytes) return refuse('size');
    const listed = await listZip(archive, ZIP);
    if (!listed.ok) return refuse(zipProblem(listed.error.detail));
    // Folders count as a refused type: a pack is flat.
    if (!listed.value.every((name) => PACK_FILE.test(name))) return refuse('type');
    const extracted = await extractZip(archive, dest, (p) => p, ZIP);
    if (!extracted.ok) return refuse(zipProblem(extracted.error.detail));

    const names = new Set(await readdir(dest));
    if (!names.has(THEME_JSON)) return refuse('theme');
    let json: unknown;
    try {
      json = JSON.parse(await readFile(join(dest, THEME_JSON), 'utf8'));
    } catch {
      return refuse('theme');
    }
    const parsed = ThemeFileSchema.safeParse(json);
    if (!parsed.success) return refuse('theme');
    const used = filesOf(parsed.data);
    if (!used.every((f) => names.has(f))) return refuse('theme');

    for (const name of names) {
      const bytes = await readFile(join(dest, name));
      if (name.endsWith('.svg')) {
        const text = bytes.toString('utf8');
        if (SVG_SCRIPT.test(text) || SVG_REMOTE.test(text)) return refuse('script');
        // Entities can expand without bound; the playlist parser refuses them too (ADR-150).
        if (!/<svg[\s>]/i.test(text) || /<!doctype|<!entity/i.test(text)) return refuse('image');
      } else if (name === CUSTOM_CSS) {
        // The check user stylesheets get too (6.4): @import, url() but app images, escapes.
        const problem = cssProblem(bytes.toString('utf8'));
        if (problem) return refuse(problem === 'size' ? 'size' : 'script');
      } else if (name !== THEME_JSON) {
        const size = imageSize(bytes);
        const typed = MAGIC[name.slice(name.lastIndexOf('.') + 1)]?.(bytes) ?? false;
        if (!typed || !size || Math.max(size.width, size.height) > PACK_LIMITS.imageSide)
          return refuse('image');
      }
    }
    // Nothing a pack brings may move: the 3 Hz flash rule binds it (security.md §8, ADR-551).
    for (const name of names)
      if (moves(name, await readFile(join(dest, name)))) return refuse('motion');
    for (const name of names) if (!used.includes(name)) await rm(join(dest, name));
    return ok(parsed.data);
  } catch {
    return refuse('archive');
  }
}
