// The Milkdrop visualizer's UI side (phase-7 §7.2, ADR-477): an iframe at nusic-viz://, posted each
// channel's latest samples and the chosen preset once per frame it should draw. Only messages from
// that frame's window, at its origin, that parse are heard, and it can only say "ready" or "failed".
import { VIZ_ORIGIN } from '../../shared/constants';
import { FromVizSchema, type ToViz } from '../../shared/viz-frame';
import { useSettings } from '../stores/settings';
import { latest } from './feed';
import type { Renderer } from './renderers';

/** A frame that hasn't said it draws by then gets the fallback. */
const READY_MS = 5000;
/** No engine frame for this long (paused): Milkdrop holds still until the next wakes it. */
const QUIET_MS = 250;

export function milkdrop(
  frame: HTMLIFrameElement,
  on: { ready: () => void; failed: () => void },
): Renderer {
  let ready = false;
  const timer = setTimeout(on.failed, READY_MS);
  const listen = (e: MessageEvent<unknown>): void => {
    if (e.source !== frame.contentWindow || e.origin !== VIZ_ORIGIN) return;
    const m = FromVizSchema.safeParse(e.data);
    if (!m.success) return;
    clearTimeout(timer);
    if (m.data.type === 'failed') on.failed();
    else {
      ready = true;
      on.ready();
    }
  };
  addEventListener('message', listen);
  return {
    backend: 'webgl2',
    resize: () => undefined,
    draw(now) {
      const arrived = latest();
      if (!ready || !arrived) return false;
      const s = useSettings.getState();
      const levels: ToViz = {
        type: 'levels',
        timeL: arrived.frame.timeL,
        timeR: arrived.frame.timeR,
        preset: s['visualizer.milkdropPreset'],
        cycle: s['visualizer.milkdropCycle'],
      };
      frame.contentWindow?.postMessage(levels, VIZ_ORIGIN);
      return now - arrived.at < QUIET_MS;
    },
    dispose() {
      clearTimeout(timer);
      removeEventListener('message', listen);
    },
  };
}
