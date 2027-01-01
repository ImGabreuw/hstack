import type { Database } from 'bun:sqlite';
import { digest } from '@hstack/utils/filesystem';

// One OTLP log record or metric data point, as received. Both JSON strings omit account identity attributes.
export type SourceRecord = {
  signal: 'log' | 'metric';
  name: string;
  session: string | null;
  occurredAt: number | null;
  resource: string;
  payload: string;
};

// Writes the batch and marks each session for processing in one transaction.
// Duplicate records are ignored, so a retried export stores nothing twice.
export function writeSourceRecords(
  db: Database,
  records: SourceRecord[],
  receivedAt: number,
): void {
  if (records.length === 0) return;
  db.transaction(() => {
    const resource = db.query<{ resource_id: number }, [string, string]>(
      `INSERT INTO source_otel_resource (resource_hash, payload) VALUES (?,?)
       ON CONFLICT(resource_hash) DO UPDATE SET payload=payload
       RETURNING resource_id`,
    );
    const record = db.query(
      `INSERT OR IGNORE INTO source_otel_record
         (record_hash, resource_id, signal, name, session_id, occurred_at, received_at, payload)
       VALUES (?,?,?,?,?,?,?,?)`,
    );
    const queue = db.query(
      `INSERT INTO processing_queue (session_id, marked_at) VALUES (?,?)
       ON CONFLICT(session_id) DO UPDATE SET marked_at=excluded.marked_at`,
    );
    for (const item of records) {
      const resourceHash = digest(item.resource);
      const row = resource.get(resourceHash, item.resource);
      if (!row) throw new Error('source resource was not stored');
      record.run(
        digest(JSON.stringify([item.signal, resourceHash, item.payload])),
        row.resource_id,
        item.signal,
        item.name,
        item.session,
        item.occurredAt,
        receivedAt,
        item.payload,
      );
      if (item.session) queue.run(item.session, receivedAt);
    }
  }).immediate();
}

// Removes records and transcript lines older than the retention window, then resources no record still uses.
export function pruneSource(db: Database, days: number, now = Date.now()) {
  const cutoff = now - days * 86400000;
  db.transaction(() => {
    db.query('DELETE FROM source_otel_record WHERE received_at < ?').run(
      cutoff,
    );
    // File rows stay. Deleting one would make the next sync read the whole old file again.
    db.query('DELETE FROM source_transcript_line WHERE ingested_at < ?').run(
      cutoff,
    );
    // Sessions older than the window have lost their raw rows. Their usage_ rows stay.
    db.query(
      `UPDATE usage_session SET source_purged_at = ?
       WHERE source_purged_at IS NULL AND last_activity_at < ?`,
    ).run(now, cutoff);
    db.query(
      `DELETE FROM source_otel_resource WHERE NOT EXISTS (
         SELECT 1 FROM source_otel_record r WHERE r.resource_id = source_otel_resource.resource_id)`,
    ).run();
  }).immediate();
}
