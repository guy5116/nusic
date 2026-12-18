import { useLayoutEffect, useRef, useState } from 'react';
import { t } from '../../shared/i18n';
import { runCommand } from '../commands';
import { useNotices } from '../stores/notices';
import { motion } from '../theme/engine';
import { slide } from '../ui/motion';
import styles from './Notices.module.css';

type Notice = ReturnType<typeof useNotices.getState>['items'][number];
/** A notice on its way out, and the place it held. */
interface Leaving {
  notice: Notice;
  at: number;
}

/**
 * Toast choreography (phase-7 §7.5, ADR-501): a notice rises in, one that goes fades off to the
 * side, and then the others close up, each sliding from where it stood. Only with full motion;
 * otherwise notices come and go at once.
 */
function useChoreography(items: Notice[]) {
  const [prev, setPrev] = useState(items);
  const [leaving, setLeaving] = useState<Leaving[]>([]);
  if (items !== prev) {
    setPrev(items);
    if (motion() === 'full') {
      const gone = prev
        .map((notice, at) => ({ notice, at }))
        .filter(({ notice }) => !items.some((n) => n.id === notice.id));
      if (gone.length > 0) setLeaving((l) => [...l, ...gone]);
    }
  }
  const shown: { notice: Notice; leaving: boolean }[] = items.map((notice) => ({
    notice,
    leaving: false,
  }));
  for (const { notice, at } of leaving.toSorted((a, b) => a.at - b.at))
    shown.splice(Math.min(at, shown.length), 0, { notice, leaving: true });

  const region = useRef<HTMLElement>(null);
  const tops = useRef(new Map<number, number>());
  useLayoutEffect(() => {
    const now = new Map<number, number>();
    const box = region.current;
    if (!box) return;
    // Where each stands in the layout, its slides left out; the region grows from the bottom.
    const base = box.getBoundingClientRect().top;
    for (const el of box.children) {
      if (!(el instanceof HTMLElement)) continue;
      const id = Number(el.dataset.id);
      const top = base + el.offsetTop;
      now.set(id, top);
      const was = tops.current.get(id);
      if (was !== undefined && was !== top && el.dataset.leaving === undefined)
        slide(el, was - top);
      // One that leaves goes once its way out has played (at once without one).
      if (el.dataset.leaving !== undefined && el.dataset.out === undefined) {
        el.dataset.out = '';
        void Promise.all(el.getAnimations().map((a) => a.finished)).finally(() => {
          setLeaving((l) => l.filter((x) => x.notice.id !== id));
        });
      }
    }
    tops.current = now;
  });
  return { shown, region };
}

export function Notices(): React.JSX.Element {
  const items = useNotices((s) => s.items);
  const dismiss = useNotices((s) => s.dismiss);
  const { shown, region } = useChoreography(items);
  // Only the newest change can be undone from its notice.
  const undoable = items.findLast((n) => n.undo !== undefined)?.id;
  return (
    <section ref={region} className={styles.region} aria-live="polite" data-ui="notices">
      {shown.map(({ notice: n, leaving }) => (
        <div
          key={n.id}
          className={styles.notice}
          data-state={n.level}
          data-id={n.id}
          data-leaving={leaving || undefined}
          inert={leaving}
          aria-hidden={leaving || undefined}
          role={leaving ? undefined : n.level === 'error' ? 'alert' : 'status'}
        >
          <p className={styles.text}>{t(n.messageKey, n.params ?? {})}</p>
          {n.id === undoable && (
            <button
              type="button"
              className={styles.undo}
              data-ui="notice-undo"
              onClick={() => {
                dismiss(n.id);
                runCommand('edit.undo', { entry: n.undo });
              }}
            >
              {t('notice.undo.action')}
            </button>
          )}
          {n.action && (
            <button
              type="button"
              className={styles.undo}
              data-ui="notice-action"
              onClick={() => {
                dismiss(n.id);
                if (n.action)
                  void window.nusic.commands.dispatch({
                    id: n.action.command,
                    args: {},
                    origin: 'menu',
                  });
              }}
            >
              {t(n.action.labelKey)}
            </button>
          )}
          <button
            type="button"
            className={styles.close}
            onClick={() => {
              dismiss(n.id);
            }}
            aria-label={t('import.sheet.cancel')}
          >
            ×
          </button>
        </div>
      ))}
    </section>
  );
}
