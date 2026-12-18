// Secrets live in one safeStorage-encrypted file, never in settings or logs (security.md §5).
import { existsSync, readdirSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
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

  private async readAll(): Promise<Record<string, string>> {
    if (!(await this.enc.isAvailable())) return {};
    let raw: Buffer;
    try {
      raw = await readFile(this.file);
    } catch {
      return {};
    }
    try {
      const { result, shouldReEncrypt } = await this.enc.decrypt(raw);
      const all = SecretsSchema.parse(JSON.parse(result));
      if (shouldReEncrypt) await this.writeAll(all);
      return all;
    } catch {
      log.warn('secrets file unreadable (keyring changed?); treating as empty');
      return {};
    }
  }

  private async writeAll(all: Record<string, string>): Promise<void> {
    await mkdir(dirname(this.file), { recursive: true });
    await writeFileAtomic(this.file, await this.enc.encrypt(JSON.stringify(all)));
  }

  async get(name: string): Promise<string | undefined> {
    return (await this.readAll())[name];
  }

  private writes: Promise<unknown> = Promise.resolve();

  /**
   * Each change reads the whole file and writes it back: one at a time, or two services saving at
   * once (a token refresh, a paired phone) would each drop the other's value.
   */
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.writes.then(fn);
    this.writes = run.catch(() => undefined);
    return run;
  }

  async set(name: string, value: string): Promise<Result<Record<string, never>>> {
    if (!(await this.enc.isAvailable()))
      return err('SECRETS_UNAVAILABLE', 'error.secrets.unavailable');
    await this.serial(async () => {
      await this.writeAll({ ...(await this.readAll()), [name]: value });
    });
    return ok({});
  }

  async delete(name: string): Promise<void> {
    if (!(await this.enc.isAvailable())) return;
    await this.serial(async () => {
      const { [name]: _gone, ...rest } = await this.readAll();
      await this.writeAll(rest);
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
