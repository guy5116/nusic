// The tool manager (phase-2 §2.1): what is installed and healthy, consent, install, update,
// verify and rollback for yt-dlp, ffmpeg + ffprobe and Deno, and the daily update check.
// Downloads go through the net client; offline mode stops every one of them. An install is
// staged under tools/.staging: checksum file first, then the archive streamed to disk under
// a size cap, its SHA-256 compared, extracted, pinned, run once for its version, verified
// again (ADR-029: running it must not change it), and only then moved in and made current.
// Electron specifics (the consent dialog, notices, settings) are injected by src/main/index.ts.
import { randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import type { EventPayload } from '../../shared/ipc/contract';
import { err, ok, type Result } from '../../shared/result';
import { TOOL_BINARIES, type ToolsStatus, TOOL_NAMES } from '../../shared/tools';
import type { NetClient } from '../net/client';
import { writeFileAtomic } from '../util/atomic';
import { logger } from '../util/logger';
import {
  discover as discoverTool,
  INSTALL_OF,
  runVersion,
  type Discovery,
  type ToolBinary,
} from './discover';
import {
  activate,
  INSTALLS,
  readInstall,
  rollback as rollbackLayout,
  versionDir,
  writePin,
  type InstallName,
} from './layout';
import { checkSystemBinary } from './ownership';
import {
  approxSize,
  latestRelease,
  managed,
  type Channel,
  type FfmpegBuild,
  type Release,
  type Target,
} from './sources';
import { createManifest, sha256File } from './tree';
import { ensureVerified, forgetVerified, resetVerified, verifyTreeOffThread } from './verify';
import { extractZip } from './zip';

const log = logger('tools');

export const DAY_MS = 24 * 60 * 60 * 1000;
const HOUR_MS = 60 * 60 * 1000;
const FIRST_CHECK_MS = 60_000;
const CHECKSUM_MAX_BYTES = 256 * 1024;
const PROGRESS_EVERY_MS = 250;

type Health = NonNullable<ToolsStatus['tools'][number]['managed']>['health'];
type Busy = NonNullable<ToolsStatus['tools'][number]['busy']>;
type Notice = EventPayload<'app.notice'>;

export interface ToolOptions {
  channel: Channel;
  ffmpegBuild: FfmpegBuild;
  autoUpdate: boolean;
  /** Files the user chose per binary (absolute; never from a renderer, ADR-032). */
  paths: Partial<Record<ToolBinary, string>>;
}

export interface ToolManagerDeps {
  userData: string;
  http: NetClient;
  isOffline: () => boolean;
  options: () => ToolOptions;
  /** The native consent dialog (security.md §7); true installs. */
  confirm: (install: InstallName) => Promise<boolean>;
  notify: (n: Notice) => void;
  /** Status changed; the UI fetches it again. */
  changed: () => void;
  /** The bundled tree verifier (out/main/tool-verify.js). */
  workerFile: string;
  /** Display form of a path (home as `~`); paths never go to a renderer in full (ADR-032). */
  display: (path: string) => string;
  target?: Target;
  now?: () => number;
  /** Linux distribution IDs from /etc/os-release, for the ffmpeg hint. */
  distroIds?: () => Promise<string[]>;
}

/** Persisted between sessions in tools/updates.json. */
const UpdatesSchema = z.object({
  lastCheck: z.number().int().nullable(),
  /** Newer versions the last check found. */
  available: z.record(z.string(), z.string()),
  /** Versions rolled back from; the update check skips them. */
  held: z.record(z.string(), z.string()),
});
type Updates = z.infer<typeof UpdatesSchema>;

const without = (r: Record<string, string>, k: string): Record<string, string> =>
  Object.fromEntries(Object.entries(r).filter(([key]) => key !== k));

async function osReleaseIds(): Promise<string[]> {
  const text = await readFile('/etc/os-release', 'utf8').catch(() => '');
  const pick = (k: string): string =>
    new RegExp(`^${k}="?([^"\\n]*)"?$`, 'm').exec(text)?.[1] ?? '';
  return `${pick('ID')} ${pick('ID_LIKE')}`.split(/\s+/).filter(Boolean);
}

export function distroOf(ids: string[]): ToolsStatus['distro'] {
  if (ids.includes('arch')) return 'arch';
  if (ids.some((i) => i === 'debian' || i === 'ubuntu')) return 'debian';
  if (ids.includes('fedora')) return 'fedora';
  if (ids.some((i) => i.startsWith('opensuse') || i === 'suse')) return 'suse';
  return null;
}

export class ToolManager {
  readonly toolsDir: string;
  private readonly target: Target;
  private readonly now: () => number;
  private readonly found = new Map<ToolBinary, Discovery>();
  /** Which files differ is in the log (verify.ts), not here: it is not translated. */
  private readonly health = new Map<InstallName, Health>();
  private readonly busy = new Map<InstallName, Busy>();
  private updates: Updates = { lastCheck: null, available: {}, held: {} };
  private distro: ToolsStatus['distro'] = null;
  private timers: NodeJS.Timeout[] = [];
  private lastProgress = 0;

  constructor(private readonly deps: ToolManagerDeps) {
    this.toolsDir = join(deps.userData, 'tools');
    this.target = deps.target ?? { platform: process.platform, arch: process.arch };
    this.now = deps.now ?? Date.now;
  }

  private get updatesFile(): string {
    return join(this.toolsDir, 'updates.json');
  }

  private sourceOptions() {
    const o = this.deps.options();
    return { target: this.target, channel: o.channel, ffmpegBuild: o.ffmpegBuild };
  }

  /**
   * Clears staging left by a crash, looks for every tool, verifies the single-binary installs
   * (security.md §3: rechecked at launch), and schedules the daily update check.
   */
  async start(): Promise<void> {
    await rm(join(this.toolsDir, '.staging'), { recursive: true, force: true });
    const saved = UpdatesSchema.safeParse(
      JSON.parse(await readFile(this.updatesFile, 'utf8').catch(() => 'null')),
    );
    if (saved.success) this.updates = saved.data;
    if (this.target.platform === 'linux')
      this.distro = distroOf(await (this.deps.distroIds ?? osReleaseIds)());
    await this.refresh();
    for (const install of ['deno', 'ffmpeg'] as const) {
      if ((await readInstall(this.toolsDir, install)).ok) void this.verify(install);
    }
    const tick = (): void => {
      void this.checkUpdates(false);
    };
    this.timers.push(setTimeout(tick, FIRST_CHECK_MS), setInterval(tick, HOUR_MS));
    for (const t of this.timers) t.unref();
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** Looks for every binary again: managed, then the configured file, then PATH (ADR-086). */
  async refresh(): Promise<void> {
    const paths = this.deps.options().paths;
    await Promise.all(
      TOOL_BINARIES.map(async (binary) => {
        const configuredPath = paths[binary];
        this.found.set(
          binary,
          await discoverTool(binary, {
            toolsDir: this.toolsDir,
            userData: this.deps.userData,
            ...(configuredPath === undefined ? {} : { configuredPath }),
          }),
        );
      }),
    );
    this.deps.changed();
  }

  async status(): Promise<ToolsStatus> {
    const o = this.sourceOptions();
    const paths = this.deps.options().paths;
    const tools: ToolsStatus['tools'] = [];
    for (const install of INSTALLS) {
      const active = await readInstall(this.toolsDir, install);
      const health = this.health.get(install) ?? 'unchecked';
      tools.push({
        install,
        installable: managed(install, o),
        size: approxSize(install, o),
        managed: active.ok
          ? { version: active.value.version, previous: active.value.previous ?? null, health }
          : null,
        available: this.updates.available[install] ?? null,
        busy: this.busy.get(install) ?? null,
        binaries: TOOL_BINARIES.filter((b) => INSTALL_OF[b] === install).map((binary) => {
          const d = this.found.get(binary);
          const configured = paths[binary];
          return {
            binary,
            found: d?.found
              ? {
                  path: this.deps.display(d.found.path),
                  origin: d.found.origin,
                  version: d.found.version,
                }
              : null,
            configured: configured === undefined ? null : this.deps.display(configured),
            rejected: (d?.rejected ?? []).map((r) => ({
              path: this.deps.display(r.path),
              reason: r.reason,
            })),
          };
        }),
      });
    }
    const largest = tools
      .filter((t) => t.installable)
      .sort((a, b) => b.size.download - a.size.download)[0];
    return {
      tools,
      largest: largest?.install ?? 'deno',
      lastCheck: this.updates.lastCheck,
      distro: this.distro,
    };
  }

  private setBusy(install: InstallName, busy: Busy | null): void {
    if (busy) this.busy.set(install, busy);
    else this.busy.delete(install);
    this.deps.changed();
  }

  private progress(install: InstallName, received: number, total: number): void {
    const now = this.now();
    if (now - this.lastProgress < PROGRESS_EVERY_MS) return;
    this.lastProgress = now;
    this.setBusy(install, { stage: 'download', received, total });
  }

  private setHealth(install: InstallName, r: Result<void>): void {
    const health = r.ok ? 'ok' : r.error.code === 'TOOL_TAMPERED' ? 'tampered' : 'failed';
    // Only a change is news: a listener that retries on news must not loop on a broken tool.
    if (this.health.get(install) === health) return;
    this.health.set(install, health);
    this.deps.changed();
  }

  /**
   * What the update check found, kept for the next launch. A write that fails (a full disk) is
   * logged and the session goes on with what it knows: the hourly timer calls `checkUpdates` with
   * `void`, and a rejection there would end the app (ADR-581).
   */
  private async saveUpdates(): Promise<void> {
    try {
      await mkdir(this.toolsDir, { recursive: true });
      await writeFileAtomic(this.updatesFile, `${JSON.stringify(this.updates)}\n`);
    } catch (e) {
      log.warn('tool update state not saved', e);
    }
  }

  /**
   * Installs the newest release of `install` (install, update and reinstall alike). Consent is asked
   * whenever no managed install exists, whatever the command; updating or reinstalling a tool the
   * user already agreed to does not ask again. Declining is not an error.
   */
  async install(install: InstallName, release?: Release): Promise<Result<void>> {
    if (this.busy.has(install)) return err('TOOL_BUSY', 'error.tool.busy');
    if (!managed(install, this.sourceOptions()))
      return err('TOOL_UNSUPPORTED', 'error.tool.unsupported');
    // Before the dialog: there is nothing to agree to while offline.
    if (this.deps.isOffline()) return err('NET_OFFLINE', 'error.net.offline');
    // Claimed before the first await, so a second dispatch gets TOOL_BUSY.
    this.setBusy(install, { stage: 'resolve', received: 0, total: null });
    const staging = join(this.toolsDir, '.staging', randomUUID());
    try {
      const first = !(await readInstall(this.toolsDir, install)).ok;
      if (first && !(await this.deps.confirm(install))) {
        log.info('tool install declined', install);
        return ok(undefined);
      }
      await mkdir(staging, { recursive: true });
      const r = await this.stageAndActivate(install, staging, release);
      if (!r.ok) {
        log.warn('tool install failed', install, r.error.code, r.error.detail ?? '');
        return r;
      }
      return ok(undefined);
    } catch (e) {
      log.error('tool install failed', install, e);
      return err('TOOL_INSTALL_FAILED', 'error.tool.installFailed');
    } finally {
      this.busy.delete(install);
      await rm(staging, { recursive: true, force: true }).catch(() => undefined);
      this.deps.changed();
    }
  }

  private async stageAndActivate(
    install: InstallName,
    staging: string,
    given?: Release,
  ): Promise<Result<void>> {
    const resolved = given
      ? ok(given)
      : await latestRelease(install, this.deps.http, this.sourceOptions());
    if (!resolved.ok) return resolved;
    const rel = resolved.value;

    // The published checksum first: it is small, and without it nothing is downloaded.
    const sums = await this.deps.http.request({
      url: rel.checksumUrl,
      purpose: 'tool-download',
      maxBytes: CHECKSUM_MAX_BYTES,
    });
    if (!sums.ok) return sums;
    const expected = rel.checksum(new TextDecoder().decode(sums.value.body));
    if (!expected) return err('TOOL_NO_CHECKSUM', 'error.tool.noChecksum');

    const archive = join(staging, 'download.zip');
    this.setBusy(install, { stage: 'download', received: 0, total: rel.maxBytes });
    const dl = await this.deps.http.request({
      url: rel.url,
      purpose: 'tool-download',
      toFile: archive,
      maxBytes: rel.maxBytes,
      timeoutMs: 60_000, // with toFile: a minute without a single byte
      retries: 2,
      onProgress: (n) => {
        this.progress(install, n, rel.maxBytes);
      },
    });
    if (!dl.ok) return dl;

    this.setBusy(install, { stage: 'verify', received: 0, total: null });
    if ((await sha256File(archive)).sha256 !== expected) {
      log.warn('downloaded tool does not match its published checksum', install, rel.version);
      return err('TOOL_CHECKSUM_MISMATCH', 'error.tool.checksumMismatch');
    }

    this.setBusy(install, { stage: 'extract', received: 0, total: null });
    const tree = join(staging, 'tree');
    const x = await extractZip(archive, tree, rel.map);
    if (!x.ok) return x;
    await rm(archive);
    const files = await createManifest(tree);
    for (const exe of Object.values(rel.executables)) {
      if (!files.some((f) => f.path === exe))
        return err('TOOL_ARCHIVE_INVALID', 'error.tool.archiveInvalid', 'executable missing');
      if (this.target.platform !== 'win32') await chmod(join(tree, ...exe.split('/')), 0o755);
    }

    // It must run and report a version, and running it must leave its files as they were.
    this.setBusy(install, { stage: 'check', received: 0, total: null });
    for (const [binary, exe] of Object.entries(rel.executables)) {
      const v = await runVersion(
        binary as ToolBinary,
        join(tree, ...exe.split('/')),
        this.deps.userData,
      );
      if (!v.ok) return err('TOOL_BROKEN', 'error.tool.broken', binary);
    }
    const unchanged = await verifyTreeOffThread(tree, files, this.deps.workerFile);
    if (!unchanged.ok) return unchanged;

    const dir = versionDir(this.toolsDir, install, rel.version);
    await mkdir(dirname(dir), { recursive: true });
    // Reinstalling the active version: set the old tree aside, and put it back if the move fails.
    const aside = join(staging, 'replaced');
    const replaced = await rename(dir, aside).then(
      () => true,
      () => false,
    );
    try {
      await rename(tree, dir);
    } catch (e) {
      if (replaced) await rename(aside, dir);
      throw e;
    }
    await writePin(this.toolsDir, install, rel.version, {
      schemaVersion: 1,
      executables: rel.executables,
      files,
    });
    const activated = await activate(this.toolsDir, install, rel.version);
    if (!activated.ok) return activated;
    resetVerified();
    this.health.set(install, 'ok');
    this.updates.available = without(this.updates.available, install);
    this.updates.held = without(this.updates.held, install);
    await this.saveUpdates();
    await this.refresh();
    log.info('installed tool', install, rel.version);
    this.deps.notify({
      level: 'info',
      messageKey: 'notice.tools.installed',
      params: { name: TOOL_NAMES[install], version: rel.version },
    });
    return ok(undefined);
  }

  /** Back to the previous version. The update check leaves the version rolled back from alone. */
  async rollback(install: InstallName): Promise<Result<void>> {
    if (this.busy.has(install)) return err('TOOL_BUSY', 'error.tool.busy');
    const before = await readInstall(this.toolsDir, install);
    const r = await rollbackLayout(this.toolsDir, install);
    if (!r.ok) return r;
    if (before.ok) this.updates.held[install] = before.value.version;
    await this.saveUpdates();
    resetVerified();
    this.health.delete(install);
    await this.refresh();
    return this.verify(install);
  }

  /** Diagnostics' "verify": the whole install against its pin, now, off the main thread. */
  async verify(install: InstallName): Promise<Result<void>> {
    const active = await readInstall(this.toolsDir, install);
    if (!active.ok) return active;
    const r = await verifyTreeOffThread(
      active.value.root,
      active.value.pin.files,
      this.deps.workerFile,
    );
    if (!r.ok) forgetVerified(install); // a pass earlier this session must not outlive this
    this.setHealth(install, r);
    return r;
  }

  /**
   * Looks for newer releases of the tools Nusic manages, at most once a day unless forced.
   * Notifies once per new version; installs it only when auto-update is on.
   */
  async checkUpdates(force: boolean): Promise<Result<void>> {
    if (this.deps.isOffline())
      return force ? err('NET_OFFLINE', 'error.net.offline') : ok(undefined);
    const last = this.updates.lastCheck;
    if (!force && last !== null && this.now() - last < DAY_MS) return ok(undefined);
    const o = this.deps.options();
    let checked = false;
    for (const install of INSTALLS) {
      const active = await readInstall(this.toolsDir, install);
      if (!active.ok || !managed(install, this.sourceOptions()) || this.busy.has(install)) continue;
      checked = true;
      const rel = await latestRelease(install, this.deps.http, this.sourceOptions());
      if (!rel.ok) {
        log.warn('update check failed', install, rel.error.code);
        continue;
      }
      const version = rel.value.version;
      if (version === active.value.version || version === this.updates.held[install]) {
        this.updates.available = without(this.updates.available, install);
        continue;
      }
      const fresh = this.updates.available[install] !== version;
      this.updates.available[install] = version;
      if (o.autoUpdate) {
        const r = await this.install(install, rel.value);
        if (!r.ok)
          this.deps.notify({
            level: 'warning',
            messageKey: 'notice.tools.updateFailed',
            params: { name: TOOL_NAMES[install] },
          });
      } else if (fresh) {
        this.deps.notify({
          level: 'info',
          messageKey: 'notice.tools.available',
          params: { name: TOOL_NAMES[install], version },
        });
      }
    }
    if (checked || force) {
      this.updates.lastCheck = this.now();
      await this.saveUpdates();
    }
    this.deps.changed();
    return ok(undefined);
  }

  /**
   * The path to spawn for `binary` (2.2's runner). A managed install runs only after its whole
   * tree has been verified this session (ADR-029); any other binary must still pass the
   * ownership rule, and is never hash-pinned, so a system update that changes it is accepted.
   */
  async resolve(binary: ToolBinary): Promise<Result<string>> {
    const found = this.found.get(binary)?.found;
    if (!found) return err('TOOL_NOT_INSTALLED', 'error.tool.notInstalled');
    if (found.origin === 'managed') {
      const install = INSTALL_OF[binary];
      const r = await ensureVerified(this.toolsDir, install, this.deps.workerFile);
      if (!r.ok || this.health.get(install) !== 'ok') this.setHealth(install, r);
      return r.ok ? ok(found.path) : r;
    }
    const owned = await checkSystemBinary(found.path);
    return owned.ok ? ok(owned.path) : err('TOOL_REFUSED', 'error.tool.refused', owned.reason);
  }

  /** Checks a file the user picked for `binary` the way discovery would, before it is saved. */
  async checkChosen(binary: ToolBinary, path: string): Promise<Result<string>> {
    const owned = await checkSystemBinary(path);
    if (!owned.ok) return err('TOOL_REFUSED', `tools.reason.${owned.reason}`);
    const v = await runVersion(binary, owned.path, this.deps.userData);
    return v.ok ? ok(owned.path) : err('TOOL_REFUSED', 'tools.reason.no-version');
  }
}
