// Third-party license notices (phase-0 §0.5). A Vite plugin records the package of every module
// bundled into main, preloads and renderers; production `dependencies` (shipped as node_modules
// inside the asar) are added by walking package.json the way electron-builder does. The result
// goes to resources/licenses/third-party.json, shipped as an extra resource and shown on About.
// What a package's own files can't tell is kept by hand in licenses-inside.json (ADR-557).
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';
import kept from './licenses-inside.json';

interface Pkg {
  name: string;
  version: string;
  license?: unknown;
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
}

export interface Notices {
  packages: { name: string; version: string; license: string; text: number }[];
  texts: string[];
}

interface Kept {
  /** The package's own license text, when its tarball ships none. */
  text?: string;
  /**
   * What its build file has inside, which no module id reveals: packages (some bundled inside a
   * bundled package), and code its own source says it took from elsewhere (`adaptedFrom`).
   */
  inside: { name: string; version: string; license: string; text: string; adaptedFrom?: string }[];
}

/** Hand-kept notices by `name@version` (ADR-557): a test checks them against the installed files. */
export const KEPT: Readonly<Record<string, Kept>> = kept;

const noFile = (name: string, license: string): string =>
  `${name} is licensed under ${license}. The package ships no license file; the full text is at https://spdx.org/licenses/${license}.html`;

const readPkg = (dir: string): Pkg =>
  JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as Pkg;

/** The package directory that owns a module id, or undefined for app code and virtual modules. */
export function packageDir(id: string): string | undefined {
  // Vite ids use forward slashes on every platform.
  const file = id
    .replace(/^\0/, '')
    .replace(/[?#].*$/, '')
    .replaceAll('\\', '/');
  const i = file.lastIndexOf('/node_modules/');
  if (i < 0) return undefined;
  const start = i + '/node_modules/'.length;
  const rest = file.slice(start).split('/');
  const name = rest[0]?.startsWith('@') ? rest.slice(0, 2) : rest.slice(0, 1);
  return file.slice(0, start) + name.join('/');
}

/** Production dependency closure, resolved like Node: nearest node_modules upward. */
export function prodClosure(root: string): string[] {
  const seen = new Set<string>();
  const visit = (from: string, pkg: Pkg): void => {
    const names = [
      ...Object.keys(pkg.dependencies ?? {}),
      ...Object.keys(pkg.optionalDependencies ?? {}),
    ];
    for (const name of names) {
      for (let d = from; ; d = dirname(d)) {
        const dir = join(d, 'node_modules', name);
        if (existsSync(join(dir, 'package.json'))) {
          if (!seen.has(dir)) {
            seen.add(dir);
            visit(dir, readPkg(dir));
          }
          break;
        }
        if (dirname(d) === d) break; // optional dependency not installed
      }
    }
  };
  visit(root, readPkg(root));
  return [...seen];
}

export function collectNotices(dirs: Iterable<string>): Notices {
  const texts: string[] = [];
  const index = new Map<string, number>();
  const byName = new Map<string, Notices['packages'][number]>();
  for (const dir of dirs) {
    const pkg = readPkg(dir);
    // Top-level notices, and those kept in legal/: taglib-wasm's LGPL text for TagLib (ADR-009).
    const files = [dir, join(dir, 'legal')].flatMap((d) =>
      existsSync(d)
        ? readdirSync(d)
            .filter((f) => /^(licen[cs]e|copying|notice)/i.test(f))
            .sort()
            .map((f) => join(d, f))
        : [],
    );
    const license = typeof pkg.license === 'string' ? pkg.license : 'UNKNOWN';
    const extra = KEPT[`${pkg.name}@${pkg.version}`];
    const own =
      files.map((f) => readFileSync(f, 'utf8').trim()).join('\n\n') ||
      extra?.text ||
      noFile(pkg.name, license);
    // Webamp and butterchurn each ship one file with others' work inside: their notices follow.
    const text = [
      own,
      ...(extra?.inside ?? []).map(
        (p) =>
          `--- ${p.name} ${p.version}: ${p.license} ---${p.adaptedFrom ? `\n${p.adaptedFrom}` : ''}\n\n${p.text || noFile(p.name, p.license)}`,
      ),
    ].join('\n\n');
    const hash = createHash('sha256').update(text).digest('hex');
    const ref = index.get(hash) ?? texts.push(text) - 1;
    index.set(hash, ref);
    byName.set(`${pkg.name}@${pkg.version}`, {
      name: pkg.name,
      version: pkg.version,
      license,
      text: ref,
    });
  }
  const packages = [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return { packages, texts };
}

const bundled = new Set<string>();

/** Add to every build; each closeBundle rewrites the file with everything seen so far. */
export function licenses(root: string): Plugin {
  const outFile = join(root, 'resources/licenses/third-party.json');
  return {
    name: 'nusic-licenses',
    apply: 'build',
    generateBundle() {
      for (const id of this.getModuleIds()) {
        const dir = packageDir(id);
        if (dir) bundled.add(dir);
      }
    },
    closeBundle() {
      mkdirSync(dirname(outFile), { recursive: true });
      // Electron ships as the runtime; Chromium's own notices are LICENSES.chromium.html next to the binary.
      const dirs = [...bundled, ...prodClosure(root), join(root, 'node_modules/electron')];
      const notices = collectNotices(new Set(dirs));
      writeFileSync(outFile, `${JSON.stringify(notices)}\n`);
    },
  };
}
