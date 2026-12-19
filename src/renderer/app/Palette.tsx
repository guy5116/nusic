// The command palette (phase-5 §5.2, ADR-325): Ctrl+K, then fuzzy search over commands, views,
// settings, playlists and the library. Commands come from the registry as it is, so commands
// added anywhere appear here without changes. The results are a virtualized listbox driven from
// the input (the combobox pattern), so focus never leaves the field.
import type { RemoteStatus } from '../../shared/remote';
import { useVirtualizer } from '@tanstack/react-virtual';
import {
  Fragment,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from 'react';
import { Dialog, Modal, ModalOverlay } from 'react-aria-components';
import { create } from 'zustand';
import { commandList } from '../../shared/commands';
import { canCancel } from '../../shared/downloads';
import { contains, fuzzy } from '../../shared/fuzzy';
import { hasKey, t } from '../../shared/i18n';
import {
  actionId,
  DEFAULT_KEYMAP,
  whenHolds,
  type Binding,
  type KeyContext,
} from '../../shared/keymap';
import type { SearchResult } from '../../shared/library';
import { paletteArgs, REACHED_BY } from '../../shared/palette';
import { profileLabel } from '../../shared/profile';
import { settingList } from '../../shared/settings';
import { themeName, useThemes } from '../stores/themes';
import { useProfiles } from '../stores/profiles';
import { graphic, GRAPHIC_FREQS } from '../../shared/eq';
import { onUiCommand } from '../commands';
import { bindingTitle, keyContext, shortcutOf, useKeymap } from '../keymap';
import { listAt } from '../lists';
import { goToTitle, VIEWS } from '../nav';
import { useDownloads } from '../stores/downloads';
import { useOutput } from '../stores/output';
import { ensureRows, rowOf, useLibrary } from '../stores/library';
import { usePlaylists } from '../stores/playlists';
import { useSettings } from '../stores/settings';
import { useUi } from '../stores/ui';
import { listItems } from '../views/downloadList';
import { rowHeight } from '../views/TrackTable';
import styles from './Palette.module.css';

export type EntryKind =
  'command' | 'view' | 'setting' | 'playlist' | 'download' | 'album' | 'artist' | 'song';

export interface Entry {
  key: string;
  kind: EntryKind;
  title: string;
  /** Searched too, word for word, and shown beside the title (not for settings). */
  detail?: string;
  shortcut?: string;
  run: () => void;
}

/** Where the palette was opened from: commands and selections apply there. */
interface Opener {
  el: Element | null;
  ctx: KeyContext;
}

const usePalette = create<{ opener: Opener | null }>()(() => ({ opener: null }));

/** Song results the library search returns are ranked among the rest at this score (ADR-325). */
const LIBRARY_SCORE = 60;
/** An entry found by its description, not its title. */
const DETAIL_SCORE = 30;
const KIND_ORDER: readonly EntryKind[] = [
  'command',
  'setting',
  'view',
  'playlist',
  'download',
  'album',
  'artist',
  'song',
];

const dispatch = (id: string, args: unknown): void => {
  void window.nusic.commands.dispatch({ id, args, origin: 'palette' });
};
const go = (view: string): void => {
  dispatch('nav.go', { view });
};
const argLabel = (v: unknown): string => {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return hasKey(`palette.arg.${s}`) ? t(`palette.arg.${s}`) : s;
};

/** A library folder, as the palette names it. */
export interface RootName {
  id: number;
  name: string;
}

/** An import with songs found on YouTube, ready to download (3.2). */
export interface MatchedImport {
  id: string;
  name: string;
  count: number;
}

/** A watch folder (5.4), as the palette names it. */
export interface WatchName {
  id: string;
  name: string;
  auto: boolean;
}

/** Everything but the library: built once per opening, from the opener's context (ADR-325). */
export function staticEntries(
  opener: Opener,
  keymap: readonly Binding[],
  roots: readonly RootName[] = [],
  matched: readonly MatchedImport[] = [],
  watched: readonly WatchName[] = [],
  remote: RemoteStatus | null = null,
): Entry[] {
  const out: Entry[] = [];
  // The LAN remote's paired devices and guests' requests (phase-5 §5.5).
  for (const d of remote?.devices ?? [])
    out.push({
      key: `remote-revoke:${d.id}`,
      kind: 'command',
      title: `${t('cmd.remote.revoke')}: ${t(`remote.${d.role}`, { n: d.n })}`,
      run: () => {
        dispatch('remote.revoke', { id: d.id });
      },
    });
  for (const r of remote?.requests ?? [])
    for (const id of ['party.approve', 'party.decline'] as const)
      out.push({
        key: `${id}:${String(r.id)}`,
        kind: 'command',
        title: `${t(`cmd.${id}`)}: ${r.title}`,
        run: () => {
          dispatch(id, { id: r.id });
        },
      });
  for (const def of commandList) {
    if (def.id === 'palette.open' || !whenHolds(def.when, opener.ctx)) continue;
    const choices = paletteArgs(def);
    const title = t(def.titleKey);
    if (choices) {
      for (const args of choices) {
        const values = Object.values(args);
        const shortcut = shortcutOf(keymap, def.id, args);
        out.push({
          key: `cmd:${def.id}:${JSON.stringify(args)}`,
          kind: 'command',
          title: values.length > 0 ? `${title}: ${values.map(argLabel).join(', ')}` : title,
          ...(shortcut ? { shortcut } : {}),
          run: () => {
            dispatch(def.id, args);
          },
        });
      }
    } else if (!(def.id in REACHED_BY)) {
      // No other way in: the command with the args its default and user keys give it ("Seek
      // −5 s"), listed even when the user took the key away.
      const seen = new Set<string>();
      for (const b of [...DEFAULT_KEYMAP, ...keymap]) {
        const id = actionId(b.command, b.args);
        if (b.command !== def.id || !b.args || seen.has(id)) continue;
        seen.add(id);
        const args = b.args;
        const shortcut = shortcutOf(keymap, def.id, args);
        out.push({
          key: `act:${id}`,
          kind: 'command',
          title: bindingTitle(def.id, args),
          ...(shortcut ? { shortcut } : {}),
          run: () => {
            dispatch(def.id, args);
          },
        });
      }
    }
  }
  for (const [path] of VIEWS) {
    out.push({
      key: `view:${path}`,
      kind: 'view',
      title: goToTitle(path) ?? path,
      run: () => {
        go(path);
      },
    });
  }
  for (const s of settingList) {
    if (('hidden' in s && s.hidden) || ('unlisted' in s && s.unlisted)) continue;
    out.push({
      key: `set:${s.id}`,
      kind: 'setting',
      title: t(s.labelKey),
      detail: t(s.descriptionKey),
      run: () => {
        go(`settings/${s.id.replaceAll('.', '/')}`);
      },
    });
  }
  const playlists = usePlaylists.getState().list;
  for (const p of playlists) {
    out.push({
      key: `pl:${String(p.id)}`,
      kind: 'playlist',
      title: p.name,
      run: () => {
        go(`playlist/${String(p.id)}`);
      },
    });
  }
  // The open playlist: what its menu does.
  const open = /^#\/playlist\/(\d+)$/.exec(window.location.hash)?.[1];
  const current = playlists.find((p) => String(p.id) === open);
  if (current) {
    const id = current.id;
    const on = (cmd: string, run: () => void): void => {
      out.push({
        key: `cur:${cmd}`,
        kind: 'command',
        title: `${t(`cmd.${cmd}`)}: ${current.name}`,
        run,
      });
    };
    on('playlist.rename', () => {
      useUi.getState().askName({ kind: 'rename', id, name: current.name });
    });
    // Pinned to the sidebar, or not (phase-6 §6.5).
    const pin = useSettings.getState()['layout.pinnedPlaylists'].includes(id)
      ? 'playlist.unpin'
      : 'playlist.pin';
    for (const cmd of ['playlist.duplicate', 'playlist.delete', 'playlist.export', pin])
      on(cmd, () => {
        dispatch(cmd, { id });
      });
    // Kept in sync with its source, or offered to be (phase-3 §3.6): main refuses a playlist
    // with no source it can re-check, and says so.
    if (current.kind === 'linked') {
      for (const cmd of ['playlist.checkLink', 'playlist.unlink'])
        on(cmd, () => {
          dispatch(cmd, { id });
        });
      for (const auto of [true, false])
        out.push({
          key: `cur:playlist.linkOptions:${String(auto)}`,
          kind: 'command',
          title: `${t(auto ? 'playlist.link.autoOn' : 'playlist.link.autoOff')}: ${current.name}`,
          run: () => {
            dispatch('playlist.linkOptions', { id, auto });
          },
        });
    } else if (current.kind === 'manual')
      on('playlist.link', () => {
        dispatch('playlist.link', { id });
      });
    // The rule editor, which saves with this command (as Rename's dialog does).
    if (current.kind === 'smart')
      on('playlist.saveSmart', () => {
        useUi.getState().editSmart(id);
      });
  }
  // The selection of the list it was opened from.
  const tracks = opener.ctx.hasSelection ? (listAt(opener.el)?.tracks?.() ?? []) : [];
  if (tracks.length > 0)
    for (const p of playlists.filter((x) => x.kind !== 'smart'))
      out.push({
        key: `add:${String(p.id)}`,
        kind: 'command',
        title: `${t('cmd.playlist.add')}: ${p.name}`,
        run: () => {
          dispatch('playlist.add', { id: p.id, trackIds: tracks });
        },
      });
  const jobs = useDownloads.getState().jobs;
  const firstQueued = listItems(jobs.values(), false).find(
    (i) => i.kind === 'job' && i.section === 'queued',
  );
  const first = firstQueued?.kind === 'job' ? firstQueued.job.id : null;
  for (const job of jobs.values()) {
    const name = job.title ?? job.url;
    const trackId = job.trackId;
    if (job.status === 'done' && trackId !== null)
      out.push({
        key: `dl-play:${job.id}`,
        kind: 'download',
        title: `${t('cmd.playback.playTrack')}: ${name}`,
        run: () => {
          dispatch('playback.playTrack', { trackId });
        },
      });
    if (job.status === 'queued' && first !== null && first !== job.id)
      out.push({
        key: `dl-top:${job.id}`,
        kind: 'download',
        title: `${t('download.moveTop')}: ${name}`,
        run: () => {
          dispatch('downloads.move', { id: job.id, before: first });
        },
      });
    if (canCancel(job.status) && job.status !== 'needs_review')
      out.push({
        key: `dl-cancel:${job.id}`,
        kind: 'download',
        title: `${t('cmd.downloads.cancel')}: ${name}`,
        run: () => {
          dispatch('downloads.cancel', { id: job.id });
        },
      });
    if (job.status === 'failed' || job.status === 'canceled')
      out.push({
        key: `dl-retry:${job.id}`,
        kind: 'download',
        title: `${t('cmd.downloads.retry')}: ${name}`,
        run: () => {
          dispatch('downloads.retry', { id: job.id });
        },
      });
    if (job.status === 'failed')
      out.push({
        key: `dl-report:${job.id}`,
        kind: 'download',
        title: `${t('cmd.downloads.copyReport')}: ${name}`,
        run: () => {
          dispatch('downloads.copyReport', { id: job.id });
        },
      });
  }
  for (const root of roots)
    out.push({
      key: `root-remove:${String(root.id)}`,
      kind: 'command',
      title: `${t('cmd.library.removeFolder')}: ${root.name}`,
      run: () => {
        dispatch('library.removeFolder', { rootId: root.id });
      },
    });
  for (const w of watched) {
    out.push({
      key: `watch-remove:${w.id}`,
      kind: 'command',
      title: `${t('cmd.watch.removeFolder')}: ${w.name}`,
      run: () => {
        dispatch('watch.removeFolder', { id: w.id });
      },
    });
    out.push({
      key: `watch-auto:${w.id}`,
      kind: 'command',
      title: `${t(w.auto ? 'cmd.watch.offer' : 'cmd.watch.setAuto')}: ${w.name}`,
      run: () => {
        dispatch('watch.setAuto', { id: w.id, auto: !w.auto });
      },
    });
  }
  for (const m of matched)
    out.push({
      key: `import-dl:${m.id}`,
      kind: 'command',
      title: `${t('import.files.download', { count: m.count })}: ${m.name}`,
      run: () => {
        dispatch('import.download', { id: m.id });
      },
    });
  // Each theme, as the menu's Theme submenu offers them (6.1), the user's too (6.2).
  for (const [id, file] of useThemes.getState().all)
    out.push({
      key: `theme:${id}`,
      kind: 'command',
      title: `${t('cmd.view.setTheme')}: ${themeName(id, file)}`,
      run: () => {
        dispatch('view.setTheme', { id });
      },
    });
  // Each profile (6.6), as the tray's Profile submenu offers them.
  for (const name of useProfiles.getState().names)
    out.push({
      key: `profile:${name}`,
      kind: 'command',
      title: `${t('cmd.profile.switch')}: ${profileLabel(name)}`,
      run: () => {
        dispatch('profile.switch', { name });
      },
    });
  // Output devices and EQ presets (4.3), as the Sound view offers them.
  const output = useOutput.getState().view;
  if (output) {
    const entry = (key: string, title: string, run: () => void): void => {
      out.push({ key, kind: 'command', title, run });
    };
    for (const d of [{ id: null, label: t('sound.systemDefault') }, ...output.devices])
      entry(`output:${d.id ?? ''}`, `${t('cmd.output.select')}: ${d.label}`, () => {
        dispatch('output.select', { deviceId: d.id });
      });
    entry('eq:off', `${t('cmd.eq.select')}: ${t('sound.off')}`, () => {
      dispatch('eq.select', { presetId: null });
    });
    for (const p of output.presets) {
      const name = p.builtin ? t(`eq.preset.${p.name}`) : p.name;
      entry(`eq:${String(p.id)}`, `${t('cmd.eq.select')}: ${name}`, () => {
        dispatch('eq.select', { presetId: p.id });
      });
      if (!p.builtin)
        entry(`eq-delete:${String(p.id)}`, `${t('cmd.eq.delete')}: ${name}`, () => {
          dispatch('eq.delete', { presetId: p.id });
        });
    }
    // The EQ's mode, as the Sound view switches it.
    const current = output.presets.find((p) => p.id === output.presetId);
    if (current?.kind === 'parametric')
      entry('eq-mode', `${t('cmd.eq.edit')}: ${t('sound.graphic')}`, () => {
        dispatch('eq.edit', { kind: 'graphic', filters: graphic(GRAPHIC_FREQS.map(() => 0)) });
      });
    else
      entry('eq-mode', `${t('cmd.eq.edit')}: ${t('sound.parametric')}`, () => {
        dispatch('eq.edit', { kind: 'parametric', filters: current?.filters ?? [] });
      });
  }
  return out;
}

export interface Ranked {
  entry: Entry;
  score: number;
  positions: number[];
}

/** Entries matching the query, best first; with no query, all of them in kind order. */
export function rank(entries: readonly Entry[], query: string): Ranked[] {
  const out: Ranked[] = [];
  for (const entry of entries) {
    const m = fuzzy(query, entry.title);
    if (m) {
      out.push({ entry, score: m.score, positions: m.positions });
      continue;
    }
    // A description matches only word for word: letters scattered over a sentence say nothing.
    if (entry.detail !== undefined && contains(query, entry.detail))
      out.push({ entry, score: DETAIL_SCORE, positions: [] });
  }
  const kind = (r: Ranked): number => KIND_ORDER.indexOf(r.entry.kind);
  return out.sort((a, b) => b.score - a.score || kind(a) - kind(b));
}

/** Library results: albums and artists by name, songs in the search's order (ADR-325). */
function libraryEntries(r: SearchResult, query: string): Ranked[] {
  const out: Ranked[] = [];
  const named = (entry: Entry, i: number): void => {
    const m = fuzzy(query, entry.title);
    out.push({
      entry,
      score: m ? m.score : LIBRARY_SCORE - 1 - i * 0.001,
      positions: m?.positions ?? [],
    });
  };
  r.albums.forEach((a, i) => {
    named(
      {
        key: `album:${String(a.id)}`,
        kind: 'album',
        title: a.title,
        detail: a.artist ?? '',
        run: () => {
          go(`album/${String(a.id)}`);
        },
      },
      i,
    );
  });
  r.artists.forEach((a, i) => {
    named(
      {
        key: `artist:${String(a.id)}`,
        kind: 'artist',
        title: a.name,
        run: () => {
          go(`artist/${String(a.id)}`);
        },
      },
      i,
    );
  });
  // All of them at once, as `nusic --play` does (phase-5 §5.3).
  if (r.tracks.length > 1)
    out.push({
      entry: {
        key: 'song:all',
        kind: 'command',
        title: t('palette.playMatches', { query }),
        run: () => {
          dispatch('library.play', { query });
        },
      },
      score: LIBRARY_SCORE,
      positions: [],
    });
  r.tracks.forEach((id, i) => {
    out.push({
      entry: {
        key: `song:${String(id)}`,
        kind: 'song',
        title: '',
        run: () => {
          dispatch('queue.playContext', {
            source: { kind: 'search', name: query },
            trackIds: r.tracks,
            index: i,
          });
        },
      },
      score: LIBRARY_SCORE - i * 0.001,
      positions: [],
    });
  });
  return out;
}

export function Palette(): React.JSX.Element {
  const opener = usePalette((s) => s.opener);
  useEffect(
    () =>
      onUiCommand('palette.open', () => {
        // Ctrl+K again closes it.
        if (usePalette.getState().opener) {
          usePalette.setState({ opener: null });
          return;
        }
        const el = document.activeElement;
        usePalette.setState({ opener: { el, ctx: keyContext(el) } });
      }),
    [],
  );
  const close = (): void => {
    usePalette.setState({ opener: null });
  };
  return (
    <ModalOverlay
      isOpen={opener !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      isDismissable
      className={styles.overlay ?? ''}
    >
      <Modal className={styles.modal ?? ''}>
        <Dialog aria-label={t('palette.title')} className={styles.dialog ?? ''} data-ui="palette">
          {opener && <PaletteBody opener={opener} close={close} />}
        </Dialog>
      </Modal>
    </ModalOverlay>
  );
}

function PaletteBody({ opener, close }: { opener: Opener; close: () => void }): React.JSX.Element {
  const keymap = useKeymap();
  const [query, setQuery] = useState('');
  const [found, setFound] = useState<{ query: string; result: SearchResult } | null>(null);
  const [active, setActive] = useState(0);
  const listId = useId();
  const scroll = useRef<HTMLDivElement>(null);
  const [rowH] = useState(() => rowHeight('--palette-row-height'));
  useLibrary((s) => s.rows); // song titles arrive

  const [roots, setRoots] = useState<readonly RootName[]>([]);
  useEffect(() => {
    let live = true;
    void window.nusic.library.roots({}).then((r) => {
      if (live && r.ok) setRoots(r.value.roots.map((x) => ({ id: x.id, name: x.name })));
    });
    return () => {
      live = false;
    };
  }, []);
  const [matched, setMatched] = useState<readonly MatchedImport[]>([]);
  useEffect(() => {
    let live = true;
    void window.nusic.imports.list({}).then((r) => {
      if (live && r.ok)
        setMatched(
          r.value.sessions
            .filter((s) => s.auto > 0)
            .map((s) => ({ id: s.id, name: s.name, count: s.auto })),
        );
    });
    return () => {
      live = false;
    };
  }, []);
  const [watched, setWatched] = useState<readonly WatchName[]>([]);
  useEffect(() => {
    let live = true;
    void window.nusic.portability.state({}).then((r) => {
      if (live && r.ok)
        setWatched(r.value.watch.folders.map(({ id, name, auto }) => ({ id, name, auto })));
    });
    return () => {
      live = false;
    };
  }, []);
  const [remote, setRemote] = useState<RemoteStatus | null>(null);
  useEffect(() => {
    let live = true;
    void window.nusic.remote.status({}).then((r) => {
      if (live && r.ok) setRemote(r.value);
    });
    return () => {
      live = false;
    };
  }, []);
  const base = useMemo(
    () => staticEntries(opener, keymap, roots, matched, watched, remote),
    [opener, keymap, roots, matched, watched, remote],
  );
  const q = query.trim();
  useEffect(() => {
    if (q === '') return;
    let live = true;
    void window.nusic.library.search({ query: q }).then((r) => {
      if (live && r.ok) setFound({ query: q, result: r.value });
    });
    return () => {
      live = false;
    };
  }, [q]);
  const results = useMemo(() => {
    const own = rank(base, q);
    if (q === '' || found?.query !== q) return own;
    const kind = (r: Ranked): number => KIND_ORDER.indexOf(r.entry.kind);
    return [...own, ...libraryEntries(found.result, q)].sort(
      (a, b) => b.score - a.score || kind(a) - kind(b),
    );
  }, [base, q, found]);
  const at = Math.min(active, Math.max(0, results.length - 1));

  const v = useVirtualizer({
    count: results.length,
    getScrollElement: () => scroll.current,
    estimateSize: () => rowH,
    overscan: 8,
  });
  const items = v.getVirtualItems();
  const songs = items
    .map((it) => results[it.index]?.entry.key ?? '')
    .filter((k) => k.startsWith('song:'))
    .map((k) => Number(k.slice(5)));
  const songKey = songs.join(',');
  useEffect(() => {
    if (songKey !== '') ensureRows(songKey.split(',').map(Number));
  }, [songKey]);
  useLayoutEffect(() => {
    if (results.length > 0) v.scrollToIndex(at, { align: 'auto' });
  }, [at, results.length, v]);

  const choose = (r: Ranked | undefined): void => {
    if (!r) return;
    close();
    // The command applies where the palette was opened: give focus back first.
    setTimeout(() => {
      if (opener.el instanceof HTMLElement && opener.el.isConnected) opener.el.focus();
      r.entry.run();
    }, 0);
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const page = Math.max(1, Math.floor((scroll.current?.clientHeight ?? 0) / rowH) - 1);
    const to = (i: number): void => {
      setActive(Math.max(0, Math.min(results.length - 1, i)));
    };
    if (e.key === 'ArrowDown') to(at + 1);
    else if (e.key === 'ArrowUp') to(at - 1);
    else if (e.key === 'PageDown') to(at + page);
    else if (e.key === 'PageUp') to(at - page);
    else if (e.key === 'Enter') choose(results[at]);
    else return;
    e.preventDefault();
  };
  const optionId = (i: number): string => `${listId}-${String(i)}`;

  return (
    <>
      <input
        className={styles.input}
        data-ui="palette-input"
        role="combobox"
        aria-label={t('palette.title')}
        aria-expanded="true"
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={results.length > 0 ? optionId(at) : undefined}
        placeholder={t('palette.placeholder')}
        value={query}
        autoFocus
        spellCheck={false}
        onChange={(e) => {
          setQuery(e.target.value);
          setActive(0);
        }}
        onKeyDown={onKeyDown}
      />
      <div ref={scroll} className={styles.scroll}>
        <div
          id={listId}
          role="listbox"
          aria-label={t('palette.results')}
          className={styles.list}
          style={{ height: v.getTotalSize() }}
        >
          {items.map((it) => {
            const r = results[it.index];
            if (!r) return null;
            const { entry } = r;
            const row = entry.kind === 'song' ? rowOf(Number(entry.key.slice(5))) : undefined;
            const title = entry.kind === 'song' ? (row?.title ?? '…') : entry.title;
            const detail =
              entry.kind === 'song'
                ? (row?.artist ?? '')
                : entry.kind === 'setting'
                  ? ''
                  : entry.detail;
            return (
              <div
                key={entry.key}
                id={optionId(it.index)}
                role="option"
                aria-selected={it.index === at}
                aria-setsize={results.length}
                aria-posinset={it.index + 1}
                className={styles.option}
                data-ui="palette-option"
                data-kind={entry.kind}
                data-state={it.index === at ? 'active' : 'idle'}
                style={{ transform: `translateY(${String(it.start)}px)`, height: rowH }}
                onPointerMove={() => {
                  if (it.index !== at) setActive(it.index);
                }}
                onClick={() => {
                  choose(r);
                }}
              >
                <span className={styles.title}>
                  <Highlight text={title} positions={r.positions} />
                  {detail ? <span className={styles.detail}>{detail}</span> : null}
                </span>
                {entry.shortcut ? <kbd className={styles.kbd}>{entry.shortcut}</kbd> : null}
                <span className={styles.kind}>{t(`palette.kind.${entry.kind}`)}</span>
              </div>
            );
          })}
        </div>
        {results.length === 0 && (
          <p className={styles.empty} role="status">
            {t('palette.none')}
          </p>
        )}
      </div>
    </>
  );
}

function Highlight({ text, positions }: { text: string; positions: number[] }): React.JSX.Element {
  if (positions.length === 0) return <>{text}</>;
  const marked = new Set(positions);
  const chars = Array.from(text);
  const parts: { text: string; mark: boolean }[] = [];
  chars.forEach((ch, i) => {
    const mark = marked.has(i);
    const last = parts.at(-1);
    if (last?.mark === mark) last.text += ch;
    else parts.push({ text: ch, mark });
  });
  return (
    <>
      {parts.map((p, i) =>
        p.mark ? (
          <mark key={i} className={styles.mark}>
            {p.text}
          </mark>
        ) : (
          <Fragment key={i}>{p.text}</Fragment>
        ),
      )}
    </>
  );
}
