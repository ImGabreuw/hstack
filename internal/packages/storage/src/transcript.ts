import type { Database } from 'bun:sqlite';

export type TranscriptKind = 'session' | 'subagent' | 'subagent_meta';

export type TranscriptFile = {
  path: string;
  kind: TranscriptKind;
  sessionId: string;
  agentId: string | null;
};

export type TranscriptFileState = {
  fileId: number;
  generation: number;
  byteOffset: number;
  prefixHash: string;
};

// One complete JSONL line. payload is the line without account keys, gzip-compressed.
export type TranscriptLine = {
  byteOffset: number;
  lineType: string;
  entryUuid: string | null;
  occurredAt: number | null;
  payloadBytes: number;
  payload: Uint8Array;
};

export function latestTranscriptFile(
  db: Database,
  path: string,
): TranscriptFileState | null {
  const row = db
    .query<
      {
        file_id: number;
        generation: number;
        byte_offset: number;
        prefix_hash: string;
      },
      [string]
    >(
      'SELECT file_id, generation, byte_offset, prefix_hash FROM source_transcript_file WHERE path=? ORDER BY generation DESC LIMIT 1',
    )
    .get(path);
  if (!row) return null;
  return {
    fileId: row.file_id,
    generation: row.generation,
    byteOffset: row.byte_offset,
    prefixHash: row.prefix_hash,
  };
}

// A new generation starts when the file shrinks or its already-read prefix changes. Old lines stay.
export function startTranscriptGeneration(
  db: Database,
  file: TranscriptFile,
  generation: number,
  prefixHash: string,
  now: number,
): number {
  const row = db
    .query<
      { file_id: number },
      [string, number, string, string, string | null, string, number, number]
    >(
      `INSERT INTO source_transcript_file
         (path, generation, kind, session_id, agent_id, byte_offset, prefix_hash, first_seen_at, last_read_at)
       VALUES (?,?,?,?,?,0,?,?,?)
       RETURNING file_id`,
    )
    .get(
      file.path,
      generation,
      file.kind,
      file.sessionId,
      file.agentId,
      prefixHash,
      now,
      now,
    );
  return row?.file_id ?? 0;
}

// Writes the new lines, moves the read position, and marks the session for processing, in one transaction.
export function appendTranscriptLines(
  db: Database,
  fileId: number,
  sessionId: string,
  lines: TranscriptLine[],
  position: { byteOffset: number; prefixHash: string },
  now: number,
): void {
  db.transaction(() => {
    const line = db.query(
      `INSERT OR IGNORE INTO source_transcript_line
         (file_id, byte_offset, line_type, entry_uuid, occurred_at, ingested_at, payload_bytes, payload)
       VALUES (?,?,?,?,?,?,?,?)`,
    );
    for (const item of lines)
      line.run(
        fileId,
        item.byteOffset,
        item.lineType,
        item.entryUuid,
        item.occurredAt,
        now,
        item.payloadBytes,
        item.payload,
      );
    db.query(
      'UPDATE source_transcript_file SET byte_offset=?, prefix_hash=?, last_read_at=? WHERE file_id=?',
    ).run(position.byteOffset, position.prefixHash, now, fileId);
    if (lines.length > 0)
      db.query(
        `INSERT INTO processing_queue (session_id, marked_at) VALUES (?,?)
         ON CONFLICT(session_id) DO UPDATE SET marked_at=excluded.marked_at`,
      ).run(sessionId, now);
  }).immediate();
}
