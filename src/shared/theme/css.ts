// The user's stylesheet and a theme's custom.css (phase-6 §6.4, security.md §7, ADR-410). CSS is
// checked as text before any window adopts it: no @import, no url() but `nusic-media:` and `data:`
// (what the UI's CSP lets images load), no escapes that could spell either another way, and a size
// cap. Main checks it when it reads the file; each window checks it again at the IPC boundary.
// The CSP stays the last word on what loads.
import { z } from 'zod';
import { SCHEME_MEDIA } from '../constants';

export const CSS_MAX_BYTES = 256 * 1024;

/** Why a stylesheet was refused; each has `customCss.problem.<problem>`. */
export const CSS_PROBLEMS = ['size', 'escape', 'import', 'script', 'url'] as const;
export type CssProblem = (typeof CSS_PROBLEMS)[number];

/** Script features of old engines; none runs in Chromium, refused so CSS stays plain data. */
const SCRIPT =
  /(?<![\w-])(?:java|vb)script\s*:|expression\s*\(|-moz-binding|(?<![\w-])behavior\s*:/i;
/** Functions that take a URL as a bare string; url() is the one way to name an image. */
const STRING_URLS = /image-set\(|(?<![\w-])(?:image|src)\(/i;
const URL_OPEN = /url\(/gi;
/** What a url() may name: an app image or inline data, nothing that leaves the device. */
const ALLOWED_URL = new RegExp(`^\\s*['"]?(?:${SCHEME_MEDIA}:|data:)`, 'i');

/**
 * The first reason `text` can't be adopted, or null. Checked on the raw text, comments and strings
 * included: stripping comments first would let a string holding `/*` hide a url() from the check.
 */
export function cssProblem(text: string): CssProblem | null {
  if (text.length > CSS_MAX_BYTES || new TextEncoder().encode(text).length > CSS_MAX_BYTES)
    return 'size';
  if (text.includes('\\')) return 'escape';
  if (/@import/i.test(text)) return 'import';
  if (SCRIPT.test(text)) return 'script';
  if (STRING_URLS.test(text)) return 'url';
  for (const m of text.matchAll(URL_OPEN))
    if (!ALLOWED_URL.test(text.slice(m.index + m[0].length, m.index + m[0].length + 40)))
      return 'url';
  return null;
}

/** Stylesheet text a window may adopt. */
export const CssTextSchema = z
  .string()
  .max(CSS_MAX_BYTES)
  .refine((t) => cssProblem(t) === null);

/** The user's stylesheet as windows see it: its file's name (never its path), text and trouble. */
export const UserCssSchema = z.object({
  name: z.string().max(255).nullable(),
  /** The last text that passed; a later write that fails keeps it. */
  css: CssTextSchema.nullable(),
  problem: z.enum([...CSS_PROBLEMS, 'unreadable']).nullable(),
});
export type UserCss = z.output<typeof UserCssSchema>;
