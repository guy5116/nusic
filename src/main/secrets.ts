// Secrets live in one safeStorage-encrypted file, never in settings or logs (security.md §5).
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { err, ok, type Result } from '../shared/result';
import { writeFileAtomic } from './util/atomic';
import { logger } from './util/logger';

const log = logger('secrets');

export interface Encryptor {
  isAvailable(): Promise<boolean>;
  encrypt(plain: string): Promise<Buffer>;
  /** `shouldReEncrypt` is set when the key rotated; the store then rewrites the file. */
  decrypt(cipher: Buffer): Promise<{ result: string; shouldReEncrypt: boolean }>;
  /** e.g. gnome_libsecret, kwallet6, basic_text, or the platform name. */
  backend(): string;
}

const SecretsSchema = z.record(z.string(), z.string());
type Done = Result<Record<string, never>>;

export class SecretStore {
  constructor(
    private readonly file: string,
    private readonly enc: Encryptor,
  ) {}

  /** True when secrets would only be obfuscated (Linux basic_text). */
  get weak(): boolean {
    return this.enc.backend() === 'basic_text';
  }

  get backend(): string {
    return this.enc.backend();
  }

  /**
   * The file is there but the last read couldn't decrypt or parse it (the keyring locked, or
   * another password store this launch). Its sign-ins aren't lost, so nothing is written over it
   * until it reads again or the user sets it aside (ADR-582).
   */
  get unreadable(): boolean {
    return this.unreadableFile;
  }

  private unreadableFile = false;

  /** The stored values; `unreadable` is this read's own answer, which a concurrent read can't change. */
  private async readAll(): Promise<{
    all: Record<string, string>;
    reEncrypt: boolean;
    unreadable: boolean;
  }> {
    const none = { all: {}, reEncrypt: false, unreadable: false };
    if (!(await this.enc.isAvailable())) return none;
    let raw: Buffer;
    try {
      raw = await readFile(this.file);
    } catch (e) {
      // Not there yet: nothing stored. There but unreadable (EACCES, EIO): not written over.
      this.unreadableFile = (e as NodeJS.ErrnoException).code !== 'ENOENT';
      return { ...none, unreadable: this.unreadableFile };
    }
    try {
      const { result, shouldReEncrypt } = await this.enc.decrypt(raw);
      const all = SecretsSchema.parse(JSON.parse(result));
      this.unreadableFile = false;
      return { all, reEncrypt: shouldReEncrypt, unreadable: false };
    } catch {
      if (!this.unreadableFile)
        log.warn('secrets file unreadable (keyring locked or changed?); kept, and not written');
      this.unreadableFile = true;
      return { ...none, unreadable: true };
    }
  }

  async get(name: string): Promise<string | undefined> {
    const { all, reEncrypt } = await this.readAll();
    // The key rotated: written again with the new one, in turn with other writes.
    if (reEncrypt) void this.change((fresh) => fresh);
    return all[name];
  }

  private writes: Promise<unknown> = Promise.resolve();

  /**
   * Each change reads the whole file and writes it back: one at a time, or two services saving at
   * once (a token refresh, a paired phone) would each drop the other's value. A write that fails
   * (a full disk) is a failed Result, never a rejection (ADR-581).
   */
  private queued(fn: () => Promise<Done>): Promise<Done> {
    const run = this.writes.then(async () => {
      try {
        return await fn();
      } catch (e) {
        log.warn('secrets file not written', e);
        return err('SECRETS_WRITE_FAILED', 'error.secrets.writeFailed');
      }
    });
    this.writes = run;
    return run;
  }

  private change(fn: (all: Record<string, string>) => Record<string, string>): Promise<Done> {
    return this.queued(async () => {
      if (!(await this.enc.isAvailable()))
        return err('SECRETS_UNAVAILABLE', 'error.secrets.unavailable');
      const { all, unreadable } = await this.readAll();
      if (unreadable) return err('SECRETS_UNREADABLE', 'error.secrets.unreadable');
      await mkdir(dirname(this.file), { recursive: true });
      await writeFileAtomic(this.file, await this.enc.encrypt(JSON.stringify(fn(all))));
      return ok({});
    });
  }

  set(name: string, value: string): Promise<Done> {
    return this.change((all) => ({ ...all, [name]: value }));
  }

  delete(name: string): Promise<Done> {
    return this.change(({ [name]: _gone, ...rest }) => rest);
  }

  /**
   * The user starts over (Diagnostics): an unreadable file is renamed, never deleted, to
   * `secrets.bin.unreadable-<ms>` beside it, and new sign-ins can be saved again.
   */
  setAside(now = Date.now()): Promise<Done> {
    return this.queued(async () => {
      if (!(await this.readAll()).unreadable) return ok({});
      await rename(this.file, `${this.file}.unreadable-${String(now)}`);
      this.unreadableFile = false;
      log.info('unreadable secrets file set aside');
      return ok({});
    });
  }
}

// Desktops for which Chromium already picks a real keyring (platform-notes.md §Secrets).
const KNOWN_DESKTOPS = /gnome|unity|cinnamon|pantheon|deepin|xfce|ukui|kde|lxqt/i;

/**
 * On bare compositors (Hyprland, Niri, Sway…) Chromium falls back to basic_text even when a
 * Secret Service provider is installed. Returns the password-store switch to set before
 * `app.ready`, or undefined (ADR-024).
 */
export function linuxPasswordStore(env: NodeJS.ProcessEnv, hasSwitch: boolean): string | undefined {
  if (hasSwitch) return undefined;
  if (KNOWN_DESKTOPS.test(env.XDG_CURRENT_DESKTOP ?? '')) return undefined;
  const dataDirs = (env.XDG_DATA_DIRS || '/usr/local/share:/usr/share').split(':');
  const provider = dataDirs.some((d) => {
    const dir = join(d, 'dbus-1', 'services');
    return existsSync(dir) && readdirSync(dir).includes('org.freedesktop.secrets.service');
  });
  return provider ? 'gnome-libsecret' : undefined;
}
