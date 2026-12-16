// The tool manager as the UI sees it (phase-2 §2.1). Paths are for display only (ADR-032).
import { z } from 'zod';

/** What Nusic installs. ffprobe ships inside the ffmpeg install. */
export const TOOL_INSTALLS = ['yt-dlp', 'ffmpeg', 'deno'] as const;
export const TOOL_BINARIES = ['yt-dlp', 'ffmpeg', 'ffprobe', 'deno'] as const;
export const ToolInstallSchema = z.enum(TOOL_INSTALLS);
/** Product names as their projects write them; not translated. */
export const TOOL_NAMES = {
  'yt-dlp': 'yt-dlp',
  ffmpeg: 'ffmpeg',
  ffprobe: 'ffprobe',
  deno: 'Deno',
} as const;
export const ToolBinarySchema = z.enum(TOOL_BINARIES);
export type ToolInstall = z.infer<typeof ToolInstallSchema>;
export type ToolBinaryName = z.infer<typeof ToolBinarySchema>;

const int = z.number().int();

export const ToolsStatusSchema = z.object({
  tools: z.array(
    z.object({
      install: ToolInstallSchema,
      /** Nusic can install this tool here (ffmpeg only on Windows; elsewhere the system's). */
      installable: z.boolean(),
      /** About how many MB it downloads and takes on disk. */
      size: z.object({ download: int, disk: int }),
      /** The managed install, when there is one. */
      managed: z
        .object({
          version: z.string(),
          previous: z.string().nullable(),
          /** `unchecked` until verified this session (ADR-029). */
          health: z.enum(['unchecked', 'ok', 'tampered', 'failed']),
          detail: z.string().nullable(),
        })
        .nullable(),
      /** A newer version on the chosen channel, found by the last update check. */
      available: z.string().nullable(),
      busy: z
        .object({
          stage: z.enum(['resolve', 'download', 'verify', 'extract', 'check']),
          received: int,
          total: int.nullable(),
        })
        .nullable(),
      binaries: z.array(
        z.object({
          binary: ToolBinarySchema,
          found: z
            .object({
              path: z.string(),
              origin: z.enum(['managed', 'configured', 'path']),
              version: z.string(),
            })
            .nullable(),
          /** A file the user chose for this binary. */
          configured: z.string().nullable(),
          /** Candidates passed over, and why. */
          rejected: z.array(z.object({ path: z.string(), reason: z.string() })),
        }),
      ),
    }),
  ),
  /** The largest download among the tools Nusic installs here. */
  largest: ToolInstallSchema,
  lastCheck: int.nullable(),
  /** Linux: which package manager's ffmpeg command to suggest. */
  distro: z.enum(['arch', 'debian', 'fedora', 'suse']).nullable(),
});
export type ToolsStatus = z.infer<typeof ToolsStatusSchema>;

/** The i18n key naming where a tool comes from: its release page, or the system's packages. */
export function toolSourceKey(
  install: ToolInstall,
  channel: 'stable' | 'nightly',
  build: 'yt-dlp' | 'gyan',
  installable: boolean,
): string {
  if (!installable) return 'tools.source.system';
  if (install === 'yt-dlp') return `tools.source.yt-dlp.${channel}`;
  if (install === 'ffmpeg') return `tools.source.ffmpeg.${build}`;
  return 'tools.source.deno';
}
