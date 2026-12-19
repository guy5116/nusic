// The classic-skin frame (phase-7 §7.4, ADR-494, ADR-495): Webamp draws the user's `.wsz` as a
// skin over Nusic's transport, in a `nusic-viz://skin` iframe with no preload and no IPC. The skin
// file comes from this origin (main serves the imported copy); everything else comes from the UI by
// `postMessage`: the deck and the song. Webamp plays nothing; what the user does in it goes back
// to the UI as one of a few transport intents.
import Webamp from 'webamp';
import {
  SkinIdSchema,
  ToSkinSchema,
  type FromSkin,
  type SkinFrameDebug,
  type ToSkin,
} from '../shared/skin-frame';
import { bridgeMedia, CURRENT_URL, NEXT_URL, NusicMedia } from './media';
import './skin.css';

/** The main window's size in skin pixels. */
const WIDTH = 275;
/** Webamp's playlist IDs for the song and the hidden next entry (ADR-494). */
const CURRENT = 1;
const NEXT = 2;
/** `VISUALIZER_ORDER.indexOf('NONE')` in Webamp 2.3.1: its visualizer stays off (ADR-498). */
const VISUALIZER_NONE = 2;

/** What the frame reads of Webamp's store and sends it (its `redux` types aren't installed). */
interface WebampAction {
  type: string;
  [key: string]: unknown;
}
interface WebampStore {
  dispatch(action: WebampAction): void;
  getState(): {
    media: { status: string; volume: number };
    userInput: { focus: string | null };
    display: { skinImages: Record<string, unknown>; visualizerStyle: number; marqueeStep: number };
  };
}

// frame-ancestors (main's CSP header) makes this the UI's origin.
const parentOrigin = location.ancestorOrigins[0] ?? '';
const say = (m: FromSkin): void => {
  if (parentOrigin) parent.postMessage(m, parentOrigin);
};

// Webamp takes files by its open dialogs (a detached input it clicks) and by drops. A skin comes
// only through main's import (ADR-496), songs only from Nusic: both are refused here. Its
// context menus offer little else (files, skins, a link, Exit), so they don't open (skin.css
// covers the menu button). Its wheel handler adds the wheel's raw delta to the volume, a jump of
// 50 or more a notch, louder scrolling down: refused (security.md §8, hearing).
HTMLInputElement.prototype.click = function (this: HTMLInputElement): void {
  if (this.type !== 'file') HTMLElement.prototype.click.call(this);
};
for (const type of ['dragenter', 'dragover', 'drop', 'contextmenu', 'wheel'] as const)
  addEventListener(
    type,
    (e) => {
      e.preventDefault();
      e.stopPropagation();
    },
    { capture: true, passive: false },
  );

// Webamp refocuses its window whenever the window's contents change while nothing in the frame has
// focus: every step of the marquee would pull focus, and Nusic's keys, out of the UI. Only a click
// focuses the frame (and the UI takes focus back, ADR-499).
// eslint-disable-next-line @typescript-eslint/unbound-method -- called on its element below
const focus = HTMLElement.prototype.focus;
HTMLElement.prototype.focus = function (this: HTMLElement, options?: FocusOptions): void {
  if (document.hasFocus()) focus.call(this, options);
};

// Webamp adds its stylesheets as <style> tags, which this page's CSP refuses (no 'unsafe-inline').
// Their text is applied through the CSSOM instead, as constructed sheets in the same order: the
// way Nusic applies themes and user CSS (security.md §7). Such sheets can't @import.
const sheets = new Map<HTMLStyleElement, { sheet: CSSStyleSheet; text: string }>();
new MutationObserver(() => {
  document.adoptedStyleSheets = [...document.querySelectorAll('style')].map((el) => {
    const s = sheets.get(el) ?? { sheet: new CSSStyleSheet(), text: '' };
    sheets.set(el, s);
    if (s.text !== el.textContent) {
      s.text = el.textContent;
      s.sheet.replaceSync(s.text);
    }
    return s.sheet;
  });
  for (const el of sheets.keys()) if (!el.isConnected) sheets.delete(el);
}).observe(document.head, { childList: true, subtree: true, characterData: true });

// The main window fills the frame's width.
const fit = (): void => {
  document.documentElement.style.setProperty('--scale', String(innerWidth / WIDTH));
};
addEventListener('resize', fit);
fit();

let applying = false;
/** Reduced motion, hidden or covered: the marquee holds still (ADR-498). */
let still = false;
let hasTrack = false;
bridgeMedia({ applying: () => applying, say });
const apply = (run: () => void): void => {
  applying = true;
  try {
    run();
  } finally {
    applying = false;
  }
};

/**
 * What a click in Webamp may change on its own: how it shows things, never what plays (ADR-494).
 * The rest waits for Nusic's state; while that is applied, everything passes. Its window stays
 * where it was put: no dragging, and no moving "back on screen" while the frame resizes.
 */
const LOCAL = new Set([
  'TOGGLE_TIME_MODE',
  'STEP_MARQUEE',
  'SET_FOCUS',
  'UNSET_FOCUS',
  'SET_SCRUB_POSITION',
  'SET_FOCUSED_WINDOW',
  'SET_VOLUME',
  'SEEK_TO_PERCENT_COMPLETE',
  'LOADING',
  'LOADED',
  'SET_SKIN_DATA',
  'NETWORK_CONNECTED',
  'NETWORK_DISCONNECTED',
]);
const middleware =
  () =>
  (next: (action: WebampAction) => unknown) =>
  (action: WebampAction): unknown => {
    if (applying || (LOCAL.has(action.type) && !(still && action.type === 'STEP_MARQUEE')))
      return next(action);
    // Webamp found nothing before the song: its previous button (ADR-494).
    if (action.type === 'IS_STOPPED' && hasTrack) say({ type: 'previous' });
    // Its × button would stop Nusic on the way out; there is no out.
    if (action.type === 'CLOSE_REQUESTED') (action.cancel as () => void)();
    return undefined;
  };

let webamp: Webamp | null = null;
let store: WebampStore | null = null;
let ready = false;
let shown = '';

/** Webamp's playlist: the song, then the hidden entry its next button finds. */
function setTrack(s: WebampStore, track: ToSkin['track']): void {
  s.dispatch({ type: 'REMOVE_ALL_TRACKS' });
  hasTrack = track !== null;
  if (!track) return;
  const { title, artist, album, duration } = track;
  s.dispatch({ type: 'ADD_TRACK_FROM_URL', id: CURRENT, url: CURRENT_URL, duration, atIndex: 0 });
  s.dispatch({ type: 'SET_MEDIA_TAGS', id: CURRENT, title, artist, album });
  s.dispatch({ type: 'ADD_TRACK_FROM_URL', id: NEXT, url: NEXT_URL, duration: null, atIndex: 1 });
  s.dispatch({ type: 'BUFFER_TRACK', id: CURRENT });
}

function render(state: ToSkin): void {
  const media = webamp?.media;
  if (!store || !(media instanceof NusicMedia)) return;
  const s = store;
  still = state.still;
  document.documentElement.toggleAttribute('data-still', still);
  apply(() => {
    const key = JSON.stringify(state.track);
    if (key !== shown) {
      shown = key;
      setTrack(s, state.track);
    }
    media.elapsed = state.position;
    media.length = state.track?.duration ?? 0;
    media.emit('timeupdate');
    const status = !state.track ? 'STOPPED' : state.playing ? 'PLAYING' : 'PAUSED';
    if (s.getState().media.status !== status)
      s.dispatch({ type: { PLAYING: 'IS_PLAYING', PAUSED: 'PAUSE', STOPPED: 'STOP' }[status] });
    // While the volume is dragged, the slider follows the pointer, not the echo.
    const volume = Math.round(state.volume * 100);
    const now = s.getState();
    if (now.userInput.focus !== 'volume' && now.media.volume !== volume)
      s.dispatch({ type: 'SET_VOLUME', volume });
  });
}

/** Tests' fixed clock (non-release builds, ADR-553): ms since it was fixed; null, the wall clock. */
let fixed: number | null = null;

addEventListener('message', (e: MessageEvent<unknown>) => {
  if (e.source !== parent || e.origin !== parentOrigin || !ready || fixed !== null) return;
  const m = ToSkinSchema.safeParse(e.data);
  if (m.success) render(m.data);
});

async function start(): Promise<void> {
  // renderInto wants #stage positioned: the stylesheet has to be in.
  if (document.readyState !== 'complete')
    await new Promise<void>((done) => {
      addEventListener(
        'load',
        () => {
          done();
        },
        { once: true },
      );
    });
  const id = SkinIdSchema.safeParse(new URLSearchParams(location.search).get('skin'));
  const stage = document.getElementById('stage');
  if (!id.success || !stage) {
    say({ type: 'failed' });
    return;
  }
  let rendered: Promise<void>;
  // Webamp's own setup (its volume, layout and centring) is applied state, not a user's click.
  applying = true;
  try {
    webamp = new Webamp({
      initialSkin: { url: `/skins/${id.data}.wsz` },
      // Only the main window: the others close.
      windowLayout: { main: { position: { top: 0, left: 0 } } },
      __customMediaClass: NusicMedia,
      __customMiddlewares: [middleware],
      __initialState: { display: { visualizerStyle: VISUALIZER_NONE } },
    });
    store = webamp.store;
    // The main window at #stage's corner, absolutely: Webamp then doesn't centre it, which it would
    // by #stage's laid-out size, 0 while the frame isn't shown.
    store.dispatch({
      type: 'UPDATE_WINDOW_POSITIONS',
      positions: { main: { x: 0, y: 0 } },
      absolute: true,
    });
    rendered = webamp.renderInto(stage);
  } finally {
    applying = false;
  }
  await rendered;
  // A skin that didn't parse leaves the main window without its bitmap.
  if (!('MAIN_WINDOW_BACKGROUND' in store.getState().display.skinImages)) {
    say({ type: 'failed' });
    return;
  }
  ready = true;
  say({ type: 'ready' });
}

// Before Webamp starts, so its intervals go through the tests' clock.
if (__NUSIC_FLAVOR__ !== 'release') {
  // The flash test steps the frame on a fixed clock, as Milkdrop's steps its own (ADR-478,
  // ADR-553): every interval keeps running on the wall clock until `fix`, then only by `step`.
  const timers = new Map<number, { run: () => void; every: number; due: number }>();
  const setLive = window.setInterval.bind(window);
  const clearLive = window.clearInterval.bind(window);
  window.setInterval = ((handler: TimerHandler, every = 0, ...args: unknown[]): number => {
    const run = (): void => {
      if (typeof handler === 'function') (handler as (...a: unknown[]) => void)(...args);
    };
    const id = setLive(() => {
      if (fixed === null) run();
    }, every);
    timers.set(id, { run, every: Math.max(every, 1), due: (fixed ?? 0) + every });
    return id;
  }) as typeof window.setInterval;
  window.clearInterval = (id?: number): void => {
    if (id !== undefined) timers.delete(id);
    clearLive(id);
  };
  const debug: SkinFrameDebug = {
    fix: () => {
      fixed = 0;
      for (const t of timers.values()) t.due = t.every;
      for (const a of document.getAnimations()) a.pause();
    },
    step: (ms) => {
      if (fixed === null) return;
      const now = (fixed += ms);
      for (const t of [...timers.values()]) for (; t.due <= now; t.due += t.every) t.run();
      for (const a of document.getAnimations()) {
        a.pause();
        a.currentTime = (Number(a.currentTime) || 0) + ms;
      }
      const media = webamp?.media;
      if (media instanceof NusicMedia && store?.getState().media.status === 'PLAYING') {
        media.elapsed += ms / 1000;
        media.emit('timeupdate');
      }
    },
    state: () => {
      const s = store?.getState();
      return {
        status: s?.media.status ?? '',
        volume: s?.media.volume ?? 0,
        visualizer: s?.display.visualizerStyle ?? -1,
        marqueeStep: s?.display.marqueeStep ?? 0,
      };
    },
  };
  Object.assign(window, { nusicSkinFrameDebug: debug });
}
start().catch(() => {
  say({ type: 'failed' });
});
