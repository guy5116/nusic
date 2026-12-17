// The Library Doctor's view state (phase-4 §4.8): the summary, the open check's findings, which
// of them are chosen, the copy to keep of each duplicate, the album artist chosen for each split
// album, and the preview. `doctor.fix` opens the preview; its Fix runs the check's command.
import { create } from 'zustand';
import {
  FIX_MAX,
  type CheckId,
  type DoctorSummary,
  type Finding,
  type TrashItem,
} from '../../shared/doctor';
import type { TagEdit } from '../../shared/tag-edit';
import { onUiCommand } from '../commands';

interface DoctorStore {
  summary: DoctorSummary | null;
  check: CheckId;
  /** Null until the first answer. */
  findings: Finding[] | null;
  total: number;
  /** Keys of the findings left out of the fix (all are in by default). */
  off: Set<string>;
  /** A duplicate group's key → the song to keep. */
  keep: Record<string, number>;
  /** A split album's key → the album artist to write. */
  choice: Record<string, string>;
  preview: boolean;
}

export const useDoctor = create<DoctorStore>()(() => ({
  summary: null,
  check: 'missing',
  findings: null,
  total: 0,
  off: new Set(),
  keep: {},
  choice: {},
  preview: false,
}));

const get = useDoctor.getState;
const set = useDoctor.setState;
const dispatch = window.nusic.commands.dispatch;

export async function load(): Promise<void> {
  const { check } = get();
  const [s, f] = await Promise.all([
    window.nusic.doctor.summary({}),
    window.nusic.doctor.findings({ check }),
  ]);
  if (s.ok) set({ summary: s.value });
  if (f.ok && get().check === check) set({ findings: f.value.findings, total: f.value.total });
}

/** The view opened: read new and changed files, and follow what changes, a burst at a time. */
export function open(): () => void {
  void load();
  void dispatch({ id: 'doctor.check', args: {}, origin: 'menu' });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const soon = (): void => {
    timer ??= setTimeout(() => {
      timer = undefined;
      void load();
    }, 500);
  };
  // A fix through the tag editor shows as the rescan's library change.
  const offs = [window.nusic.on('doctor.changed', soon), window.nusic.on('library.changed', soon)];
  return () => {
    clearTimeout(timer);
    for (const off of offs) off();
  };
}

export function show(check: CheckId): void {
  if (check === get().check) return;
  set({ check, findings: null, total: 0, off: new Set(), preview: false });
  void load();
}

export function toggle(key: string, on: boolean): void {
  const off = new Set(get().off);
  if (on) off.delete(key);
  else off.add(key);
  set({ off });
}

export function toggleAll(on: boolean): void {
  set({ off: on ? new Set() : new Set(get().findings?.map((f) => f.key)) });
}

/** The findings the fix takes: those chosen, as many as one fix may change. */
export function chosen(): Finding[] {
  const { findings, off } = get();
  return (findings ?? []).filter((f) => !off.has(f.key));
}

/** A group's copy to keep: the user's pick, else the first (the Doctor's proposal). */
export const keeper = (f: Finding): number => get().keep[f.key] ?? f.songs[0]?.id ?? 0;
export const albumArtist = (f: Finding): string => get().choice[f.key] ?? f.choices[0] ?? '';

/** What the fix does, as the preview shows it and Fix sends it. */
export type Plan =
  | { kind: 'remove'; trackIds: number[] }
  | { kind: 'trash'; items: TrashItem[] }
  | { kind: 'tags'; edits: TagEdit[] }
  | { kind: 'remux'; trackIds: number[] }
  | { kind: 'none' };

export function plan(check: CheckId, findings: readonly Finding[]): Plan {
  const ids = findings.flatMap((f) => f.songs.map((s) => s.id)).slice(0, FIX_MAX);
  switch (check) {
    case 'missing':
      return { kind: 'remove', trackIds: ids };
    case 'seekHeader':
      return { kind: 'remux', trackIds: ids };
    case 'transcode':
    case 'clipping':
      return { kind: 'trash', items: ids.map((trackId) => ({ trackId, keep: null })) };
    case 'duplicates':
    case 'similar': {
      const items = findings.flatMap((f) => {
        const keep = keeper(f);
        return f.songs.filter((s) => s.id !== keep).map((s) => ({ trackId: s.id, keep }));
      });
      return { kind: 'trash', items: items.slice(0, FIX_MAX) };
    }
    case 'albumArtist': {
      const edits = findings.flatMap((f) => {
        const name = albumArtist(f);
        return f.songs
          .filter((s) => s.albumArtist !== name && s.taggable)
          .map((s) => ({ trackId: s.id, set: { albumArtists: [name] }, rename: null }));
      });
      return { kind: 'tags', edits: edits.slice(0, FIX_MAX) };
    }
    case 'art':
    case 'untagged': {
      const edits = findings.flatMap((f) => f.edits).slice(0, FIX_MAX);
      return edits.length > 0 ? { kind: 'tags', edits } : { kind: 'none' };
    }
  }
}

export function openPreview(): void {
  if (chosen().length > 0) set({ preview: true });
}

export function closePreview(): void {
  set({ preview: false });
}

/** How many songs a plan changes. */
export function size(p: Plan): number {
  if (p.kind === 'none') return 0;
  if (p.kind === 'trash') return p.items.length;
  return p.kind === 'tags' ? p.edits.length : p.trackIds.length;
}

export function fix(): void {
  const p = plan(get().check, chosen());
  set({ preview: false });
  if (size(p) === 0) return;
  const origin = 'menu';
  const sent =
    p.kind === 'remove'
      ? dispatch({ id: 'doctor.remove', args: { trackIds: p.trackIds }, origin })
      : p.kind === 'remux'
        ? dispatch({ id: 'doctor.remux', args: { trackIds: p.trackIds }, origin })
        : p.kind === 'trash'
          ? dispatch({ id: 'doctor.trash', args: { items: p.items }, origin })
          : p.kind === 'tags'
            ? dispatch({ id: 'tags.apply', args: { edits: p.edits }, origin })
            : null;
  void sent?.then(load);
}

export function ignore(): void {
  const keys = chosen().map((f) => f.key);
  if (keys.length === 0) return;
  void dispatch({
    id: 'doctor.setIgnored',
    args: { check: get().check, keys },
    origin: 'menu',
  });
}

onUiCommand('doctor.fix', openPreview);
onUiCommand('doctor.ignore', ignore);
