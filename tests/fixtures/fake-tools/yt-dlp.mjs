// Fake yt-dlp (testing.md §5, ADR-100): replays output captured from the real one, so CI never
// contacts YouTube or any other site. Node built-ins only. The launchers next to it (`yt-dlp`
// for POSIX, `launcher.cs` compiled to yt-dlp.exe on Windows) run it on the Node.js whose path
// install.ts writes to `yt-dlp.node`.
//
// The scenario comes from the URL, the last argument: `nusic-<name>` in it picks
// scenarios/<name>.<mode>, anything else `ok`. The mode is `search` for a `ytsearch` target (the
// query is the last argument), `resolve` with -J, else `download`; a missing <name>.<mode> falls
// back to ok.<mode>. A number after the name (`nusic-slow-3`)
// replaces every `@N@` in the scenario, so several links give distinct IDs and titles.
// Scenario lines (`#` starts a comment):
//   out <text>    a line on stdout          err <text>    a line on stderr
//   audio <name>  copies audio.<ext of name> (else audio.mp3) to <name> in the working directory
//                 (the job's staging)
//   thumb <name>  copies thumb.jpg to <name>, when --write-thumbnail was passed
//   mp3 <line>    runs <line> only when --audio-format mp3 was passed; `original <line>` only
//                 when no --audio-format was (the Original format, phase-2 §2.4)
//   split <line>  runs <line> only when --split-chapters was passed
//   sleep <s>     waits in a child process, so a cancel must kill the whole tree
//   exit <code>
//   once <line>   runs <line> only the first time this scenario file runs for this link
//   later <line>  runs <line> every time but the first (a list read again, phase-3 §3.6)
// Every run appends "<pid> <mode> <args…>" to $HOME/fake-yt-dlp.log, and each sleep "<pid> sleep",
// so tests see what ran and that a cancel left no process behind. A search with
// $HOME/searches.json present is answered from that file instead (see below).
import { spawn } from 'node:child_process';
import {
  appendFileSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs';
import { extname, join } from 'node:path';

const here = import.meta.dirname;
const args = process.argv.slice(2);

const write = (stream, text) =>
  new Promise((resolve) => {
    stream.write(`${text}\n`, resolve);
  });

async function main() {
  if (args[0] === '--version') return write(process.stdout, '2026.12.12');
  const mode = args.some((a) => a.startsWith('ytsearch'))
    ? 'search'
    : args.includes('-J')
      ? 'resolve'
      : 'download';
  const m = /nusic-([a-z]+(?:-[a-z]+)*)(?:-(\d+))?/.exec(args.at(-1) ?? '');
  const name = m?.[1] ?? 'ok';
  const n = m?.[2] ?? '';
  let file = join(here, 'scenarios', `${name}.${mode}`);
  if (!existsSync(file)) file = join(here, 'scenarios', `ok.${mode}`);
  const home = process.env.HOME ?? process.cwd();
  mkdirSync(home, { recursive: true });
  const log = (line) => {
    appendFileSync(join(home, 'fake-yt-dlp.log'), `${line}\n`);
  };
  log(`${process.pid} ${mode} ${args.join(' ')}`);
  // Recorded candidates (3.2): with $HOME/searches.json, a { query: entries[] } map, every
  // search target is answered from it, an unknown query with no entries.
  const recorded = join(home, 'searches.json');
  if (mode === 'search' && existsSync(recorded)) {
    const pages = JSON.parse(readFileSync(recorded, 'utf8'));
    for (const target of args.filter((a) => a.startsWith('ytsearch'))) {
      const query = target.slice(target.indexOf(':') + 1);
      await write(process.stdout, JSON.stringify({ id: query, entries: pages[query] ?? [] }));
    }
    return;
  }
  // `once` lines run on the first run of this scenario for this link only.
  const marker = join(home, `fake-${name}-${n}.${mode}.ran`);
  const first = !existsSync(marker);
  writeFileSync(marker, '');

  for (const raw of readFileSync(file, 'utf8').replaceAll('@N@', n).split(/\r?\n/)) {
    if ((raw.startsWith('once ') && !first) || (raw.startsWith('later ') && first)) continue;
    const converting = args.includes('--audio-format');
    if ((raw.startsWith('mp3 ') && !converting) || (raw.startsWith('original ') && converting))
      continue;
    if (raw.startsWith('split ') && !args.includes('--split-chapters')) continue;
    const line = raw.replace(/^(?:once|later|mp3|original|split) /, '');
    const space = line.indexOf(' ');
    const [verb, rest] = space < 0 ? [line, ''] : [line.slice(0, space), line.slice(space + 1)];
    if (verb === 'out') await write(process.stdout, rest);
    else if (verb === 'err') await write(process.stderr, rest);
    else if (verb === 'audio') {
      const own = join(here, `audio${extname(rest)}`);
      copyFileSync(existsSync(own) ? own : join(here, 'audio.mp3'), join(process.cwd(), rest));
    } else if (verb === 'thumb' && args.includes('--write-thumbnail'))
      copyFileSync(join(here, 'thumb.jpg'), join(process.cwd(), rest));
    else if (verb === 'sleep') {
      const ms = Number(rest) * 1000;
      const child = spawn(process.execPath, ['-e', `setTimeout(() => {}, ${String(ms)})`], {
        stdio: 'ignore',
      });
      log(`${String(child.pid)} sleep`);
      await new Promise((resolve) => child.on('exit', resolve));
    } else if (verb === 'exit') {
      process.exitCode = Number(rest);
      return;
    }
  }
}

await main();
