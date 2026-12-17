// A generated listening history (phase-4 §4.9) for E2E tests and `npm run shot -- stats --plays N`:
// deterministic plays over the library's songs across the last 400 days, evenings and weekends
// busier, a few favourites played far more, some skips, some imported history, and some songs no
// longer in the library. Written straight into the running app's database: no IPC writes plays.
import type { ElectronApplication, Page } from '@playwright/test';

export interface PlayRow {
  trackId: number | null;
  snapshot: string;
  startedAt: number;
  msListened: number;
  completed: boolean;
  source: string;
}

interface Song {
  id: number;
  title: string;
  artist: string;
  album: string;
  durationMs: number | null;
}

const DAY = 86_400_000;
/** Plays per local hour of the day, relative: quiet nights, a commute, busy evenings. */
const HOURS = [1, 1, 0, 0, 0, 0, 1, 3, 5, 4, 3, 3, 4, 3, 3, 3, 4, 6, 8, 9, 10, 9, 6, 3];

/** mulberry32: small, seeded, good enough to spread plays. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(weights: readonly number[], r: number): number {
  const total = weights.reduce((a, b) => a + b, 0);
  let x = r * total;
  for (let i = 0; i < weights.length; i++) {
    x -= weights[i] ?? 0;
    if (x < 0) return i;
  }
  return weights.length - 1;
}

export function planPlays(songs: readonly Song[], count: number, now: number, seed = 1): PlayRow[] {
  const random = rng(seed);
  // Zipf-like: the first songs of a shuffled order are the favourites.
  const order = [...songs].sort(() => random() - 0.5);
  const weights = order.map((_, i) => 1 / (i + 1) ** 0.9);
  const gone = [
    { title: 'Harbour Lights (Demo)', artists: 'The Lanterns', album: 'Early Tapes' },
    { title: 'Northbound', artists: 'Kite Club', album: 'Dunes' },
  ];
  const out: PlayRow[] = [];
  for (let i = 0; i < count; i++) {
    // Recent days are busier; weekends a little more.
    const daysAgo = Math.floor(400 * random() ** 1.6);
    const day = new Date(now - daysAgo * DAY);
    const weekend = day.getDay() === 0 || day.getDay() === 6;
    if (!weekend && random() < 0.15) continue;
    const at = new Date(day.getFullYear(), day.getMonth(), day.getDate(), pick(HOURS, random()));
    const startedAt = at.getTime() + Math.floor(random() * 3_600_000);
    if (startedAt > now) continue;
    const imported = daysAgo > 250 && random() < 0.5;
    const source = imported ? 'import:lastfm' : 'local';
    if (random() < 0.04) {
      const g = gone[i % gone.length];
      out.push({
        trackId: null,
        snapshot: JSON.stringify(g),
        startedAt,
        msListened: 200_000,
        completed: true,
        source,
      });
      continue;
    }
    const s = order[pick(weights, random())];
    if (!s) continue;
    const skip = !imported && random() < 0.1;
    const full = s.durationMs ?? 180_000;
    out.push({
      trackId: s.id,
      snapshot: JSON.stringify({ title: s.title, artists: s.artist, album: s.album }),
      startedAt,
      msListened: skip ? 3_000 + Math.floor(random() * 20_000) : full,
      completed: !skip,
      source,
    });
  }
  return out;
}

/** The library's songs as the UI sees them. */
async function songsOf(ui: Page): Promise<Song[]> {
  return ui.evaluate(async () => {
    const list = await window.nusic.library.list({
      source: { kind: 'all', sort: { by: 'title', desc: false } },
    });
    const ids = list.ok ? list.value.ids : [];
    const out: Song[] = [];
    for (let i = 0; i < ids.length; i += 500) {
      const r = await window.nusic.library.rows({ ids: ids.slice(i, i + 500) });
      if (r.ok)
        for (const x of r.value.rows)
          out.push({
            id: x.id,
            title: x.title,
            artist: x.artist,
            album: x.album,
            durationMs: x.durationMs,
          });
    }
    return out;
  });
}

/** Writes `rows` into the running app's library database, through its own SQLite module. */
export async function writePlays(
  app: ElectronApplication,
  rows: readonly PlayRow[],
): Promise<void> {
  await app.evaluate(async ({ app: electronApp }, plays) => {
    const { createRequire } = process.getBuiltinModule('node:module');
    const path = process.getBuiltinModule('node:path');
    const require = createRequire(path.join(electronApp.getAppPath(), 'package.json'));
    type Db = {
      prepare(sql: string): { run(...a: unknown[]): unknown };
      transaction(fn: () => void): () => void;
      pragma(p: string): unknown;
      close(): void;
    };
    const Database = require('better-sqlite3') as new (file: string) => Db;
    const db = new Database(path.join(electronApp.getPath('userData'), 'library.sqlite'));
    db.pragma('busy_timeout = 5000');
    const insert = db.prepare(
      `INSERT INTO plays (track_id, track_snapshot_json, started_at, ms_listened, completed,
         skipped, source) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    db.transaction(() => {
      for (const p of plays)
        insert.run(
          p.trackId,
          p.snapshot,
          p.startedAt,
          p.msListened,
          p.completed ? 1 : 0,
          p.completed ? 0 : 1,
          p.source,
        );
    })();
    db.close();
    await Promise.resolve();
  }, rows);
}

/** Generates `count` plays over the library the UI shows and writes them. Returns them. */
export async function seedPlays(
  app: ElectronApplication,
  ui: Page,
  count: number,
  now = Date.now(),
): Promise<PlayRow[]> {
  const rows = planPlays(await songsOf(ui), count, now);
  await writePlays(app, rows);
  return rows;
}
