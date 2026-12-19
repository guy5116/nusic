// Network Activity rows (data-model.md `net_log`): a ring buffer of the newest exchanges.
import type Database from 'better-sqlite3';
import type { NetLogRow } from './client';

export const NET_LOG_KEEP = 5_000;

export function netLogWriter(db: Database.Database, keep = NET_LOG_KEEP): (row: NetLogRow) => void {
  const insert = db.prepare(
    `INSERT INTO net_log (at, host, purpose, bytes_out, bytes_in, status)
     VALUES (@at, @host, @purpose, @bytesOut, @bytesIn, @status)`,
  );
  // Row IDs only grow (the newest row is never deleted), so the newest `keep` are the top IDs.
  const prune = db.prepare('DELETE FROM net_log WHERE id <= ?');
  return (row) => {
    const { lastInsertRowid } = insert.run(row);
    prune.run(Number(lastInsertRowid) - keep);
  };
}

/** Network Activity for the privacy view: the newest rows, and each host and purpose summed. */
export function netActivity(db: Database.Database, limit: number) {
  return {
    activity: db
      .prepare(
        `SELECT id, at, host, purpose, bytes_out AS bytesOut, bytes_in AS bytesIn, status
         FROM net_log ORDER BY id DESC LIMIT ?`,
      )
      .all(limit) as {
      id: number;
      at: number;
      host: string;
      purpose: string;
      bytesOut: number;
      bytesIn: number;
      status: number | null;
    }[],
    services: db
      .prepare(
        `SELECT host, purpose, max(at) AS last, count(*) AS count,
           sum(bytes_out) AS bytesOut, sum(bytes_in) AS bytesIn
         FROM net_log GROUP BY host, purpose ORDER BY last DESC LIMIT ?`,
      )
      .all(limit) as {
      host: string;
      purpose: string;
      last: number;
      count: number;
      bytesOut: number;
      bytesIn: number;
    }[],
  };
}

/** When the newest row of these purposes (and this host) was written; null: none is kept. */
export function lastContact(
  db: Database.Database,
  purposes: readonly string[],
  host?: string,
): number | null {
  if (purposes.length === 0) return null;
  const where = `purpose IN (${purposes.map(() => '?').join(', ')})`;
  const sql = `SELECT max(at) FROM net_log WHERE ${where}${host === undefined ? '' : ' AND host = ?'}`;
  return db
    .prepare(sql)
    .pluck()
    .get(...purposes, ...(host === undefined ? [] : [host])) as number | null;
}
