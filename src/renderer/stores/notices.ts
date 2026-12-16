import { create } from 'zustand';
import type { EventPayload } from '../../shared/ipc/contract';

type Notice = EventPayload<'app.notice'> & { id: number };

interface NoticeState {
  items: Notice[];
  dismiss: (id: number) => void;
}

let next = 1;
export const useNotices = create<NoticeState>()((set) => ({
  items: [],
  dismiss: (id) => {
    set((s) => ({ items: s.items.filter((n) => n.id !== id) }));
  },
}));

/** At most this many notices show at once; older ones make room. */
const MAX_SHOWN = 3;
const same = (a: EventPayload<'app.notice'>, b: EventPayload<'app.notice'>): boolean =>
  a.level === b.level &&
  a.messageKey === b.messageKey &&
  a.undo === b.undo &&
  JSON.stringify(a.params ?? {}) === JSON.stringify(b.params ?? {});

/** Shows a notice; one identical to a notice already on screen is not repeated. */
export function showNotice(n: EventPayload<'app.notice'>): void {
  if (useNotices.getState().items.some((m) => same(m, n))) return;
  const id = next++;
  useNotices.setState((s) => {
    // After an undo, an older notice's Undo would revert something else: it goes.
    const kept = n.messageKey.startsWith('notice.undo.')
      ? s.items.map(({ undo: _, ...m }) => m)
      : s.items;
    return { items: [...kept, { ...n, id }].slice(-MAX_SHOWN) };
  });
  if (n.level === 'info') {
    setTimeout(() => {
      useNotices.getState().dismiss(id);
    }, 8000);
  }
}

window.nusic.on('app.notice', showNotice);
