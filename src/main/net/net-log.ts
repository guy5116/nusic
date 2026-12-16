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
