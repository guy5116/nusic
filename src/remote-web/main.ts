// The LAN remote's page (phase-5 §5.5, security.md §6). Served by Nusic over plain HTTP under its
// own strict CSP; it renders text only, through textContent. The pairing token arrives in the
// link's fragment, which no request carries: the page moves it to memory, drops it from the
// address bar and history, and sends it as `Authorization: Bearer` on each request.
import './remote.css';
import {
  API,
  QUERY_MAX,
  TOKEN_PARAM,
  TOKEN_RE,
  type WireResult,
  type WireState,
  type WireTrack,
} from './api';

const root = document.getElementById('app') as HTMLElement;
let strings: Record<string, string> = {};
const s = (key: string, count?: number): string => {
  const plural =
    count === undefined ? undefined : strings[`${key}_${count === 1 ? 'one' : 'other'}`];
  return (plural ?? strings[key] ?? key).replace('{{count}}', String(count ?? ''));
};

const fragment = new URLSearchParams(location.hash.slice(1)).get(TOKEN_PARAM) ?? '';
const token = TOKEN_RE.test(fragment) ? fragment : '';
history.replaceState(null, '', location.pathname);
const auth = (): Record<string, string> => ({ Authorization: `Bearer ${token}` });

type Child = Node | string | null | false;
function el(tag: string, attrs: Record<string, string> = {}, ...children: Child[]): HTMLElement {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  for (const c of children) if (c) e.append(c);
  return e;
}
/** Replaces an element's children, skipping the absent ones. */
function fill(parent: HTMLElement, ...children: Child[]): void {
  parent.replaceChildren(...children.filter((c): c is Node | string => !!c));
}
function button(
  label: string,
  onClick: () => void,
  attrs: Record<string, string> = {},
): HTMLElement {
  const b = el('button', { type: 'button', ...attrs }, label);
  b.addEventListener('click', onClick);
  return b;
}

// Cover thumbnails come through authorized fetches, shown as blob: URLs.
const arts = new Map<string, Promise<string | null>>();
function art(hash: string | null, size: 64 | 256): HTMLElement {
  const img = el('img', {
    alt: '',
    class: size === 64 ? 'thumb' : 'cover',
    'data-ui': 'remote-art',
  });
  if (!hash) return img;
  const key = `${hash}/${String(size)}`;
  let url = arts.get(key);
  if (!url) {
    url = fetch(`${API.art}${key}`, { headers: auth() })
      .then(async (r) => (r.ok ? URL.createObjectURL(await r.blob()) : null))
      .catch(() => null);
    arts.set(key, url);
  }
  void url.then((u) => {
    if (u) img.setAttribute('src', u);
  });
  return img;
}

const status = el('p', { class: 'status', role: 'status', 'data-ui': 'remote-status' });
let statusTimer: ReturnType<typeof setTimeout> | undefined;
function say(text: string): void {
  status.textContent = text;
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => {
    status.textContent = '';
  }, 4000);
}

async function run(id: string, args: Record<string, unknown>, done: string): Promise<void> {
  let r: Response;
  try {
    r = await fetch(API.command, {
      method: 'POST',
      headers: { ...auth(), 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, args }),
    });
  } catch {
    say(s('offline'));
    return;
  }
  if (r.status === 401) {
    revoked();
    return;
  }
  const result = (await r.json().catch(() => ({ ok: false }))) as WireResult;
  if (result.ok) say(done);
  else if (r.status === 429) say(s(result.code === 'PARTY_RATE_LIMITED' ? 'limit' : 'slowDown'));
  else say(s(result.code === 'PARTY_ALREADY' ? 'already' : 'failed'));
}

const clock = (seconds: number): string =>
  `${String(Math.floor(seconds / 60))}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

let state: WireState | null = null;
let stateAt = 0;
const progress = el('p', { class: 'time', 'data-ui': 'remote-time' });
function tick(): void {
  const cur = state?.current;
  if (!state || !cur) {
    progress.textContent = '';
    return;
  }
  const length = (cur.durationMs ?? 0) / 1000;
  const elapsed = state.playing ? (performance.now() - stateAt) / 1000 : 0;
  const at = Math.min(state.position + elapsed, length || Infinity);
  progress.textContent = length ? `${clock(at)} / ${clock(length)}` : clock(at);
}
setInterval(tick, 1000);

function row(t: WireTrack, ...actions: Child[]): HTMLElement {
  return el(
    'li',
    { class: 'row', 'data-ui': 'remote-track' },
    art(t.art, 64),
    el(
      'span',
      { class: 'words' },
      el('span', { class: 'title' }, t.title),
      el('span', { class: 'sub' }, t.artist),
    ),
    ...actions,
  );
}

const nowSection = el('section', { class: 'now', 'data-ui': 'remote-now' });
const requestsSection = el('section', { 'data-ui': 'remote-requests' });
const upNextSection = el('section', { 'data-ui': 'remote-up-next' });
const results = el('ul', { class: 'list', 'data-ui': 'remote-results' });

function renderState(): void {
  if (!state) return;
  const owner = state.role === 'owner';
  const cur = state.current;
  fill(
    nowSection,
    art(cur?.art ?? null, 256),
    el('h1', { class: 'title' }, cur ? cur.title : s('nothing')),
    cur && el('p', { class: 'sub' }, [cur.artist, cur.album].filter(Boolean).join(' · ')),
    progress,
    owner &&
      el(
        'div',
        { class: 'controls' },
        button('⏮', () => void run('queue.previous', {}, ''), { 'aria-label': s('previous') }),
        button(state.playing ? '⏸' : '▶', () => void run('playback.toggle', {}, ''), {
          'aria-label': s(state.playing ? 'pause' : 'play'),
          'data-ui': 'remote-toggle',
          'data-state': state.playing ? 'playing' : 'paused',
        }),
        button('⏭', () => void run('queue.next', {}, ''), { 'aria-label': s('next') }),
      ),
    !owner && el('p', { class: 'note' }, s('guest')),
  );
  tick();
  requestsSection.replaceChildren(
    ...(state.requests.length === 0
      ? []
      : [
          el('h2', {}, s('requests')),
          el(
            'ul',
            { class: 'list' },
            ...state.requests.map((r) =>
              row(
                r.track,
                state?.voting ? el('span', { class: 'votes' }, s('votes', r.votes)) : null,
                ...(state?.voting && !r.mine && !owner
                  ? [
                      button(
                        s('vote'),
                        () => void run('party.request', { trackId: r.track.id }, s('voted')),
                      ),
                    ]
                  : []),
              ),
            ),
          ),
        ]),
  );
  upNextSection.replaceChildren(
    el('h2', {}, s('upNext')),
    state.upNext.length === 0
      ? el('p', { class: 'note' }, s('upNextEmpty'))
      : el('ul', { class: 'list' }, ...state.upNext.map((t) => row(t))),
  );
}

function renderResults(tracks: WireTrack[], query: string): void {
  if (query === '') {
    results.replaceChildren();
    return;
  }
  const owner = state?.role === 'owner';
  results.replaceChildren(
    ...(tracks.length === 0
      ? [el('li', { class: 'note' }, s('noResults'))]
      : tracks.map((t) =>
          owner
            ? row(
                t,
                button(s('playNow'), () => void run('playback.playTrack', { trackId: t.id }, '')),
                button(s('add'), () => void run('queue.add', { trackIds: [t.id] }, s('added'))),
              )
            : row(
                t,
                button(
                  s('request'),
                  () => void run('party.request', { trackId: t.id }, s('requested')),
                ),
              ),
        )),
  );
}

let searchTimer: ReturnType<typeof setTimeout> | undefined;
let searched = '';
function searchBox(): HTMLElement {
  const input = el('input', {
    type: 'search',
    maxlength: String(QUERY_MAX),
    placeholder: s('search'),
    'aria-label': s('search'),
    'data-ui': 'remote-search',
  }) as HTMLInputElement;
  input.addEventListener('input', () => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => {
      const q = input.value.trim();
      searched = q;
      if (q === '') {
        renderResults([], '');
        return;
      }
      void fetch(`${API.search}?q=${encodeURIComponent(q)}`, { headers: auth() })
        .then(async (r) => (r.ok ? ((await r.json()) as { tracks: WireTrack[] }) : null))
        .then((r) => {
          if (r && searched === q) renderResults(r.tracks, q);
        })
        .catch(() => undefined);
    }, 300);
  });
  return el('section', { class: 'search' }, input, results);
}

let stopped = false;
const isStopped = (): boolean => stopped;
function message(key: string, kind: string): void {
  stopped = true;
  root.dataset.state = kind;
  root.replaceChildren(el('p', { class: 'message', 'data-ui': 'remote-message' }, s(key)));
}
const revoked = (): void => {
  message('revoked', 'revoked');
};

/** Server-sent events over fetch, so the token goes in a header (EventSource can't send one). */
async function listen(): Promise<void> {
  const r = await fetch(API.events, { headers: auth(), cache: 'no-store' });
  if (r.status === 401) {
    revoked();
    return;
  }
  if (!r.ok || !r.body) throw new Error(String(r.status));
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) return;
    buf += value;
    for (let i = buf.indexOf('\n\n'); i >= 0; i = buf.indexOf('\n\n')) {
      const data = buf
        .slice(0, i)
        .split('\n')
        .filter((l) => l.startsWith('data: '))
        .map((l) => l.slice(6))
        .join('\n');
      buf = buf.slice(i + 2);
      if (data) {
        state = JSON.parse(data) as WireState;
        stateAt = performance.now();
        root.dataset.state = state.role;
        renderState();
      }
    }
  }
}

async function main(): Promise<void> {
  strings = (await (await fetch(API.strings)).json()) as Record<string, string>;
  document.title = s('title');
  if (!token) {
    message('noToken', 'unpaired');
    return;
  }
  root.replaceChildren(
    nowSection,
    requestsSection,
    searchBox(),
    upNextSection,
    status,
    el('p', { class: 'note' }, s('plainHttp')),
  );
  while (!isStopped()) {
    try {
      await listen();
    } catch {
      // Unreachable, or the stream broke: try again.
    }
    if (isStopped()) return;
    say(s('offline'));
    await new Promise((r) => setTimeout(r, 3000));
  }
}

void main();
