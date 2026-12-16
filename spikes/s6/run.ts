// S6 measurement suite. Build first: npx vite build --config spikes/s6/vite.config.ts
// Usage: [S6_EXTRA="impl=tv|layout=bounded|cols=10"] [S6_ONLY="scroll,sort"] npx tsx spikes/s6/run.ts [rows=50000] [payload=per-row|single] [label]
// Writes spikes/s6/out/results-<label>.json and prints a summary.
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { _electron as electron } from '@playwright/test';

const here = import.meta.dirname;
const rows = Number(process.argv[2] ?? 50_000);
const payload = process.argv[3] ?? 'per-row';
const label = process.argv[4] ?? `${rows}-${payload}`;
const env = {
  ...process.env,
  S6_USER_DATA: mkdtempSync(join(tmpdir(), 's6-')),
  S6_QUERY: `?rows=${rows}&payload=${payload}&${process.env.S6_EXTRA ?? ''}`,
} as Record<string, string>;
delete env.ELECTRON_RUN_AS_NODE;

const app = await electron.launch({
  args: [join(here, 'electron-main.mjs')],
  env,
  chromiumSandbox: true,
});
const page = await app.firstWindow();
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));
page.on('crash', () => console.error('!! renderer crashed'));
page.on('close', () => console.error('!! page closed'));
app
  .process()
  .stderr?.on('data', (d) => process.env.S6_DEBUG && process.stderr.write(`[electron] ${d}`));

// Everything in-page goes through window.__s6 (src/metrics.ts).
const s6 = <T>(fn: string, ...args: unknown[]): Promise<T> =>
  page.evaluate(([f, a]) => (window as any).__s6[f as string](...(a as unknown[])), [
    fn,
    args,
  ] as const) as Promise<T>;
const val = <T>(expr: () => T): Promise<T> => page.evaluate(expr) as Promise<T>;
const gcStats = async () => {
  await val(() => (window as any).gc());
  return s6<Record<string, number>>('domStats');
};
// Linux RSS double-counts shared pages across Chromium processes; PSS from smaps_rollup does not.
const pssMB = (pid: number) => {
  try {
    const kb = /^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1];
    return kb ? +(Number(kb) / 1024).toFixed(1) : null;
  } catch {
    return null;
  }
};
const processMemory = async () => {
  const m = (
    await app.evaluate(({ app: a }) =>
      a.getAppMetrics().map((p) => ({
        pid: p.pid,
        type: p.type,
        rssMB: +(p.memory.workingSetSize / 1024).toFixed(1),
      })),
    )
  ).map((p) => ({ ...p, pssMB: pssMB(p.pid) }));
  return {
    processes: m.map(({ type, rssMB, pssMB: pss }) => ({ type, rssMB, pssMB: pss })),
    totalPssMB: +m.reduce((s, p) => s + (p.pssMB ?? 0), 0).toFixed(1),
  };
};
const row = (i: number) => page.locator(`[role=row][aria-rowindex="${i + 1}"]`); // i = 1-based body row
/** Input → next painted frame after React committed, in ms. */
const latency = async (kind: 'pointerdown' | 'pointerup' | 'keydown') => {
  await page
    .waitForFunction((k) => (window as any).__s6.inputToPaint[k] != null, kind, { timeout: 60_000 })
    .catch(() => null);
  return page.evaluate((k) => (window as any).__s6.inputToPaint[k] as number | null, kind);
};
const selected = () => val(() => (window as any).__s6.app.selectedCount() as number);
const focusedRowIndex = () =>
  val(
    () =>
      Number(document.activeElement?.closest('[role=row]')?.getAttribute('aria-rowindex') ?? 0) - 1,
  );

const R: Record<string, any> = {
  rows,
  payload,
  extra: process.env.S6_EXTRA ?? '',
  label,
  date: new Date().toISOString(),
};
const far = Math.min(rows, 30_000);
const grid = page.getByRole('grid');
R.failures = {};
/** Runs one measurement section; a failure is recorded and the suite continues. */
const only = process.env.S6_ONLY?.split(',');
const section = async (name: string, fn: () => Promise<void>) => {
  if (only && !only.includes(name)) return;
  console.error(`… ${name}`);
  try {
    await fn();
  } catch (e) {
    R.failures[name] = String(e).slice(0, 800);
    console.error(`!! ${name} failed: ${R.failures[name]}`);
    await page.keyboard.press('Escape').catch(() => null);
  }
};

await page.waitForFunction(() => (window as any).__s6?.marks?.firstPaint, null, {
  timeout: 120_000,
});
await page.waitForTimeout(1500);
R.window = await val(() => ({
  w: innerWidth,
  h: innerHeight,
  dpr: devicePixelRatio,
  ua: navigator.userAgent.match(/Chrome\/[\d.]+|Electron\/[\d.]+/g),
}));
R.initial = {
  marks: await val(() => (window as any).__s6.marks),
  ...(await gcStats()),
  ...(await processMemory()),
};

await section('vsync + idle', async () => {
  R.vsyncMs = await s6<number>('measureVsync', 240);
  R.idle = await s6('idle', 2000);
});

await section('scroll', async () => {
  const box = (await grid.boundingBox())!;
  R.scroll = {};
  // Each test resolves when its frames are done; a stall (window hidden, rAF stopped) times out.
  const timed = async (name: string, fn: string, ...args: unknown[]) => {
    const t0 = Date.now();
    const r = await Promise.race([
      s6<any>(fn, ...args),
      new Promise((res) => setTimeout(() => res({ timedOut: true }), 120_000)),
    ]);
    console.error(`   ${name}: ${Date.now() - t0} ms wall`);
    return r;
  };
  R.scroll.slow16px = await timed('slow16px', 'sweep', 16, 1500);
  R.scroll.wholeList_800px = await timed('wholeList', 'sweep', 800);
  R.scroll.fling = [];
  for (const [start, v0] of [
    [0, 30_000],
    [600_000, 60_000],
    [rows * 32 - 2000, -60_000],
    [200_000, 120_000],
  ] as const)
    R.scroll.fling.push({
      start,
      v0,
      ...(await timed(`fling ${v0}`, 'fling', Math.max(0, start), v0)),
    });
  R.scroll.jumps300 = await timed('jumps', 'jumps', 300);
  await s6('scrollToRow', 1);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await s6('startRecording');
  const t0 = Date.now();
  for (let i = 0; i < 300; i++) await page.mouse.wheel(0, 120);
  console.error(`   wheel: ${Date.now() - t0} ms wall`);
  R.scroll.wheel300x120 = await val(() => (window as any).__s6.stopRecording());
  R.afterScroll = { ...(await gcStats()), ...(await processMemory()) };
});

await section('selection', async () => {
  const sel: Record<string, any> = {};
  await s6('scrollToRow', 1);
  await row(1).click();
  sel.click = { count: await selected(), latencyMs: await latency('pointerdown') };
  await s6('scrollToRow', far - 5);
  await row(far).click({ modifiers: ['Shift'] });
  sel.shiftClickAcrossVirtualized = {
    expected: far,
    count: await selected(),
    latencyMs: await latency('pointerdown'),
  };
  await row(far + 3 <= rows ? far + 3 : far - 10).click({ modifiers: ['ControlOrMeta'] });
  sel.ctrlClickAdd = {
    expected: far + 1,
    count: await selected(),
    latencyMs: await latency('pointerdown'),
  };
  await s6('scrollToRow', 15_000 > rows ? 10 : 15_000);
  await row(15_000 > rows ? 10 : 15_000).click({ modifiers: ['ControlOrMeta'] });
  sel.ctrlClickRemove = { expected: far, count: await selected() };
  // Keyboard: plain click on row 100, then Shift+ArrowDown past the viewport edge.
  await s6('scrollToRow', 100);
  await row(100).click();
  const top0 = await val(() => document.querySelector('[role=grid]')!.scrollTop);
  for (let i = 0; i < 60; i++) await page.keyboard.press('Shift+ArrowDown');
  sel.shiftArrowDown60 = {
    expected: 61,
    count: await selected(),
    focusedRow: await focusedRowIndex(),
    scrolledPx: (await val(() => document.querySelector('[role=grid]')!.scrollTop)) - top0,
    latencyMs: await latency('keydown'),
  };
  await page.keyboard.press('Shift+PageDown');
  sel.shiftPageDown = {
    count: await selected(),
    focusedRow: await focusedRowIndex(),
    latencyMs: await latency('keydown'),
  };
  await page.keyboard.press('Shift+End'); // in a grid, End is a within-row key: not "extend to last row"
  sel.shiftEnd = {
    count: await selected(),
    focusedRow: await focusedRowIndex(),
    latencyMs: await latency('keydown'),
  };
  await s6('scrollToRow', 100);
  await row(100).click();
  await page.keyboard.press('ControlOrMeta+Shift+End');
  sel.ctrlShiftEnd = {
    expected: rows - 99,
    count: await selected(),
    focusedRow: await focusedRowIndex(),
    latencyMs: await latency('keydown'),
  };
  await page.keyboard.press('ControlOrMeta+a');
  sel.ctrlA = {
    expected: rows,
    count: await selected(),
    raw: await val(() => ((window as any).__s6.app.selection() === 'all' ? 'all' : 'set')),
    latencyMs: await latency('keydown'),
  };
  await s6('scrollToRow', Math.floor(rows / 2));
  sel.ctrlA.renderedRowsAllAriaSelected = await val(() =>
    [...document.querySelectorAll('[role=row][aria-rowindex]:not([aria-rowindex="1"])')].every(
      (r) => r.getAttribute('aria-selected') === 'true',
    ),
  );
  sel.ctrlA.announcer = (await s6<{ text: string }[]>('announcer'))
    .map((a) => a.text)
    .join(' ')
    .split('.')
    .slice(-3)
    .join('.');
  await page.keyboard.press('Escape');
  sel.escape = { count: await selected() };
  R.selection = sel;
});

await section('drag and drop', async () => {
  const queue = page.getByTestId('queue');
  const qb = (await queue.boundingBox())!;
  const dragRowTo = async (i: number) => {
    const b = (await row(i).boundingBox())!;
    await val(() => delete (window as any).__s6.lastDrop);
    const t = (p: Promise<unknown>, what: string) =>
      Promise.race([
        p,
        new Promise((_, rej) => setTimeout(() => rej(new Error(`${what} timed out`)), 10_000)),
      ]);
    await page.mouse.move(b.x + 200, b.y + b.height / 2);
    await t(page.mouse.down(), 'mouse.down');
    console.error('  down');
    await t(page.mouse.move(b.x + 180, b.y + b.height / 2 + 10, { steps: 5 }), 'move 1');
    console.error('  moved 1', JSON.stringify(await val(() => (window as any).__s6.drag ?? null)));
    await t(page.mouse.move(qb.x + qb.width / 2, qb.y + qb.height / 2, { steps: 20 }), 'move 2');
    console.error('  moved 2');
    await page.waitForTimeout(300);
    await t(page.mouse.up(), 'mouse.up');
    console.error('  up');
    await page
      .waitForFunction(() => (window as any).__s6.lastDrop, null, { timeout: 15_000 })
      .catch(() => null);
    console.error(
      '  drop:',
      JSON.stringify(await val(() => (window as any).__s6.lastDrop ?? null)).slice(0, 200),
    );
    await page.waitForTimeout(1000);
    return val(() => ({
      drag: (window as any).__s6.drag ?? null,
      drop: (window as any).__s6.lastDrop ?? null,
    }));
  };
  const dnd: Record<string, any> = {};
  await s6('scrollToRow', 1);
  await row(1).click();
  await row(5).click({ modifiers: ['Shift'] });
  dnd.fiveRows = await dragRowTo(3);
  dnd.fiveRows.selectionAfter = await selected();
  // A selection that spans rows that are not rendered: 1..far, dragged from a rendered row.
  await s6('scrollToRow', far - 5);
  await page.waitForTimeout(1000); // clicks right after a drop + scroll are sometimes lost (see README)
  await row(far).click({ modifiers: ['Shift'] });
  const spanningSelected = await selected();
  dnd.spanningVirtualized = { selected: spanningSelected, ...(await dragRowTo(far)) };
  await page.keyboard.press('ControlOrMeta+a');
  await s6('scrollToRow', 1);
  await page.waitForTimeout(1000);
  dnd.selectAll = { selected: await selected(), ...(await dragRowTo(2)) };
  // Keyboard drag: React Aria Table starts keyboard/screen-reader drags only from <Button slot="drag">.
  // Ctrl+Arrow moves focus without touching the selection; Enter starts, Tab picks the target, Enter drops.
  await page.waitForTimeout(1000);
  await s6('scrollToRow', 1);
  await row(1).click();
  await row(3).click({ modifiers: ['Shift'] });
  await val(() => delete (window as any).__s6.lastDrop);
  for (let i = 0; i < 6; i++) {
    if (await val(() => document.activeElement?.getAttribute('slot') === 'drag')) break;
    await page.keyboard.press('ControlOrMeta+ArrowLeft');
  }
  // The fallback has no cell focus; reach its drag button directly (a hand-built grid needs a key for this).
  if (!(await val(() => document.activeElement?.getAttribute('slot') === 'drag')))
    await page.locator('[role=row][aria-rowindex="2"] [slot=drag]').focus();
  dnd.keyboard = {
    dragButtonLabel: await val(() => document.activeElement?.getAttribute('aria-label')),
  };
  await page.keyboard.press('Enter');
  await page.waitForTimeout(300);
  dnd.keyboard.focusAfterStart = await val(() =>
    document.activeElement?.getAttribute('aria-label'),
  );
  if (dnd.keyboard.focusAfterStart !== 'Queue') await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await page
    .waitForFunction(() => (window as any).__s6.lastDrop, null, { timeout: 5_000 })
    .catch(() => null);
  const kd = await val(() => (window as any).__s6.lastDrop ?? null);
  dnd.keyboard.drop = kd && { op: kd.op, itemCount: kd.itemCount, ids: kd.ids };
  dnd.keyboard.announcements = (await s6<{ text: string }[]>('announcer'))
    .map((a) => a.text)
    .join(' ')
    .split('.')
    .slice(-4)
    .join('.');
  R.dnd = dnd;
});

await section('column resize', async () => {
  await page.keyboard.press('Escape');
  await s6('scrollToRow', 1);
  const widthsOf = (col: number) =>
    page.evaluate((c) => {
      const head = document.querySelector(
        `[role=columnheader][aria-colindex="${c}"]`,
      ) as HTMLElement;
      const cells = [
        ...document.querySelectorAll(
          `[role=row] :is([role=gridcell],[role=rowheader])[aria-colindex="${c}"]`,
        ),
      ] as HTMLElement[];
      const ws = cells.map((e) => Math.round(e.getBoundingClientRect().width));
      return {
        header: Math.round(head.getBoundingClientRect().width),
        cellMin: Math.min(...ws),
        cellMax: Math.max(...ws),
        cells: ws.length,
      };
    }, col);
  const resize: Record<string, any> = { before: await widthsOf(2) };
  const rz = (await page.locator('[role=columnheader][aria-colindex="2"] .resizer').boundingBox())!;
  await page.mouse.move(rz.x + rz.width / 2, rz.y + rz.height / 2);
  await page.mouse.down();
  await s6('startRecording');
  for (let i = 1; i <= 60; i++)
    await page.mouse.move(rz.x + rz.width / 2 + i * 4, rz.y + rz.height / 2);
  await page.mouse.up();
  resize.dragFrames = await val(() => (window as any).__s6.stopRecording());
  resize.after = await widthsOf(2);
  await s6('scrollToRow', Math.floor(rows * 0.7));
  resize.afterScrollFar = await widthsOf(2);
  resize.onResizeEnd = await val(() => (window as any).__s6.resizeEnd ?? null);
  // Keyboard: the resizer is an <input type=range>; arrows resize.
  await page
    .locator('[role=columnheader][aria-colindex="2"] :is(input[type=range], [role=separator])')
    .focus();
  const kbBefore = (await widthsOf(2)).header;
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight');
  resize.keyboard = {
    before: kbBefore,
    after: (await widthsOf(2)).header,
    valuetext: await page
      .locator('[role=columnheader][aria-colindex="2"] :is(input[type=range], [role=separator])')
      .getAttribute('aria-valuetext'),
  };
  await page.keyboard.press('Escape');
  R.resize = resize;
});

await section('sort', async () => {
  const sort: Record<string, any> = {};
  await s6('scrollToRow', 1);
  await row(1).click();
  await row(3).click({ modifiers: ['Shift'] });
  const firstTitles = () =>
    val(() =>
      [...document.querySelectorAll('[role=row][aria-rowindex]:not([aria-rowindex="1"])')]
        .slice(0, 3)
        .map((r) => r.textContent),
    );
  for (const [name, dir] of [
    ['Artist', 'asc'],
    ['Artist', 'desc'],
    ['Title', 'asc'],
  ] as const) {
    await page.getByRole('columnheader', { name }).click({ position: { x: 20, y: 10 } });
    const ms = await latency('pointerup');
    await page.waitForTimeout(700); // announcements are delayed ~500 ms
    sort[`${name}-${dir}`] = {
      inputToPaintMs: ms,
      dataSortMs: +(await val(() => (window as any).__s6.marks.lastDataSortMs)).toFixed(1),
      ariaSort: await page.getByRole('columnheader', { name }).getAttribute('aria-sort'),
      announcer: (await s6<{ text: string }[]>('announcer'))
        .map((a) => a.text)
        .join(' ')
        .split('.')
        .slice(-3)
        .join('.'),
      firstRows: await firstTitles(),
      selectedAfter: await selected(),
    };
  }
  R.sort = sort;
});

await section('hide + reorder columns', async () => {
  const cols: Record<string, any> = {};
  const t0 = await val(() => performance.now());
  await val(() => (window as any).__s6.app.setColumns(['artist', 'title', 'album', 'year']));
  await page.waitForFunction((t) => (window as any).__s6.marks.lastPaint > t, t0);
  cols.toPaintMs = +((await val(() => (window as any).__s6.marks.lastPaint)) - t0).toFixed(1);
  cols.headers = await val(() =>
    [...document.querySelectorAll('[role=columnheader]')].map(
      (h) => `${h.textContent?.trim()}@${Math.round(h.getBoundingClientRect().width)}`,
    ),
  );
  cols.ariaColcount = await grid.getAttribute('aria-colcount');
  cols.firstRowCells = await val(() =>
    [
      ...(document
        .querySelector('[role=row][aria-rowindex="2"]')
        ?.querySelectorAll('[role=gridcell],[role=rowheader]') ?? []),
    ].map((c) => c.textContent),
  );
  cols.widthsState = await val(() => (window as any).__s6.app.widths());
  R.columns = cols;
});

await section('accessibility', async () => {
  const a11y: Record<string, any> = {};
  await val(() =>
    (window as any).__s6.app.setColumns(['title', 'artist', 'album', 'duration', 'year']),
  );
  await s6('scrollToRow', 1);
  a11y.grid = await val(() => {
    const g = document.querySelector('[role=grid]')!;
    return Object.fromEntries(
      ['role', 'aria-label', 'aria-rowcount', 'aria-colcount', 'aria-multiselectable'].map((a) => [
        a,
        g.getAttribute(a),
      ]),
    );
  });
  a11y.renderedRowIndexes = await val(() => {
    const ix = [...document.querySelectorAll('[role=row]')].map((r) =>
      Number(r.getAttribute('aria-rowindex')),
    );
    return {
      count: ix.length,
      min: Math.min(...ix),
      max: Math.max(...ix),
      missing: ix.filter((n) => !n).length,
    };
  });
  a11y.firstBodyRow = await val(() => {
    const r = document.querySelector('[role=row][aria-rowindex="2"]')!;
    return {
      attrs: Object.fromEntries(
        [...r.attributes]
          .filter((x) => x.name.startsWith('aria') || x.name === 'role')
          .map((x) => [x.name, x.value]),
      ),
      cells: [...r.querySelectorAll('[role=gridcell],[role=rowheader]')].map(
        (c) => `${c.getAttribute('role')}#${c.getAttribute('aria-colindex')}`,
      ),
    };
  });
  a11y.columnHeaders = await val(() =>
    [...document.querySelectorAll('[role=columnheader]')].map((h) => ({
      name: h.textContent?.trim(),
      sort: h.getAttribute('aria-sort'),
      describedby:
        document.getElementById(h.getAttribute('aria-describedby') ?? '')?.textContent ?? null,
    })),
  );
  a11y.ariaSnapshot = (await grid.ariaSnapshot()).split('\n').slice(0, 25).join('\n');
  // Chromium's accessibility tree (what AT-SPI / UIA consumers get).
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = (await cdp.send('Accessibility.getFullAXTree')) as { nodes: any[] };
  const prop = (n: any, name: string) =>
    n.properties?.find((p: any) => p.name === name)?.value?.value;
  const gridNode = nodes.find(
    (n) => n.role?.value === 'grid' || n.role?.value === 'table' || n.role?.value === 'treegrid',
  );
  const rowNodes = nodes.filter((n) => n.role?.value === 'row');
  a11y.axTree = {
    gridRole: gridNode?.role?.value,
    gridName: gridNode?.name?.value,
    gridProps: Object.fromEntries(
      (gridNode?.properties ?? []).map((p: any) => [p.name, p.value?.value]),
    ),
    rowNodes: rowNodes.length,
    sampleRows: rowNodes.slice(0, 4).map((n) => ({
      name: n.name?.value?.slice(0, 60),
      props: Object.fromEntries((n.properties ?? []).map((p: any) => [p.name, p.value?.value])),
    })),
    rowIndexProp: rowNodes.slice(0, 3).map((n) => prop(n, 'rowindex') ?? null),
  };
  R.a11y = a11y;
});

R.final = { ...(await gcStats()), ...(await processMemory()) };
R.csp = await val(() => (window as any).__s6.cspViolations);
R.errors = errors;

mkdirSync(join(here, 'out'), { recursive: true });
writeFileSync(join(here, `out/results-${label}.json`), JSON.stringify(R, null, 2));
await app.close();

// ---- summary ----
const f = (s: any) =>
  !s
    ? 'n/a'
    : `p50 ${s.interval.p50} / p95 ${s.interval.p95} / p99 ${s.interval.p99} / max ${s.interval.max} ms; work p95 ${s.work.p95} p99 ${s.work.p99} max ${s.work.max}; dropped ${s.dropped}/${s.frames}; >6.94ms ${s.over144}; >16.7ms ${s.over60}; unfilled ${s.unfilled}; longtasks ${s.longTasks}`;
console.log(`\n== ${label}  window ${R.window.w}x${R.window.h}  vsync ${R.vsyncMs} ms`);
console.log(
  'initial',
  R.initial.marks,
  'rowsInDom',
  R.initial.rowsInDom,
  'heapMB',
  R.initial.heapUsedMB,
  'totalPss',
  R.initial.totalPssMB,
);
console.log('idle      ', f(R.idle));
for (const k of ['slow16px', 'wholeList_800px', 'jumps300', 'wheel300x120'])
  console.log(k.padEnd(10), f(R.scroll?.[k]));
for (const fl of R.scroll?.fling ?? []) console.log(`fling ${fl.v0}`.padEnd(10), f(fl));
console.log('selection', JSON.stringify(R.selection, null, 0));
console.log('dnd', JSON.stringify(R.dnd, null, 0));
console.log('resize', JSON.stringify(R.resize, null, 0));
console.log('sort', JSON.stringify(R.sort, null, 0));
console.log('columns', JSON.stringify(R.columns, null, 0));
console.log('a11y', JSON.stringify(R.a11y, null, 1));
console.log(
  'final',
  JSON.stringify(R.final),
  'csp',
  R.csp,
  'errors',
  R.errors,
  'failures',
  R.failures,
);
