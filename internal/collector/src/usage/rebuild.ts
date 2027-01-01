import type { Database } from 'bun:sqlite';
import { basename } from 'node:path';
import { writeOtelFacts } from './otel-facts.ts';
import { rebuildReports } from './report.ts';
import { writeTranscriptFile } from './transcript-walk.ts';
import {
  asObj,
  asStr,
  loadOtel,
  loadTranscripts,
  type OtelRecord,
  type TranscriptFile,
} from './read.ts';

// Bump when the derivation changes. Sessions rebuilt under an older version are rebuilt again.
export const TRANSFORM_VERSION = 2;

function projectId(db: Database, cwd: string | null): number | null {
  if (!cwd) return null;
  db.query(
    'INSERT OR IGNORE INTO usage_project (root_path, name) VALUES (?, ?)',
  ).run(cwd, basename(cwd));
  return (
    db
      .query<
        { project_id: number },
        [string]
      >('SELECT project_id FROM usage_project WHERE root_path = ?')
      .get(cwd)?.project_id ?? null
  );
}

// Facts that appear on the session file's lines. The last title wins, as Claude Code renames sessions.
function sessionFacts(main: TranscriptFile) {
  let cwd: string | null = null;
  let entrypoint: string | null = null;
  let version: string | null = null;
  let title: string | null = null;
  let forkedFrom: string | null = null;
  for (const { value: d } of main.lines) {
    cwd ??= asStr(d.cwd);
    entrypoint ??= asStr(d.entrypoint);
    version ??= asStr(d.version);
    if (d.type === 'ai-title') title = asStr(d.aiTitle) ?? title;
    forkedFrom ??= asStr(asObj(d.forkedFrom).sessionId);
  }
  return { cwd, entrypoint, version, title, forkedFrom };
}

function insertSession(
  db: Database,
  sessionId: string,
  files: TranscriptFile[],
  otel: OtelRecord[],
) {
  const main = files.find((file) => file.kind === 'session');
  const facts = main
    ? sessionFacts(main)
    : {
        cwd: null,
        entrypoint: null,
        version: null,
        title: null,
        forkedFrom: null,
      };
  const otelTimes = otel.flatMap((record) =>
    record.at === null ? [] : [record.at],
  );
  const startedAt = main ? main.firstAt : Math.min(...otelTimes);
  const lastActivity = Math.max(
    0,
    ...files.map((file) => file.lastAt),
    ...otelTimes,
  );
  db.query(
    `INSERT INTO usage_session (session_id, project_id, title, entrypoint, app_version, forked_from_session_id,
       started_at, last_activity_at, has_otel, has_transcript, transform_version)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    sessionId,
    projectId(db, facts.cwd),
    facts.title,
    facts.entrypoint,
    facts.version,
    facts.forkedFrom,
    startedAt,
    lastActivity,
    otel.length > 0 ? 1 : 0,
    main ? 1 : 0,
    TRANSFORM_VERSION,
  );
}

// Replaces every usage_ row of one session. Returns false when the session has no transcript and no timed OTel record yet.
// Must run inside a transaction. Transcripts pruned from source_ are never rebuilt.
export function rebuildSession(db: Database, sessionId: string): boolean {
  const files = loadTranscripts(db, sessionId);
  const otel = loadOtel(db, sessionId);
  const hasMain = files.some((file) => file.kind === 'session');
  const hasTimedOtel = otel.some((record) => record.at !== null);
  if (!hasMain && !hasTimedOtel) return false;
  // Subagent threads hang off the main thread, so they are skipped when the main transcript is missing.
  const usable = hasMain ? files : [];

  db.query('DELETE FROM usage_session WHERE session_id = ?').run(sessionId);
  db.query('DELETE FROM usage_metric_point WHERE session_id = ?').run(
    sessionId,
  );
  insertSession(db, sessionId, usable, otel);

  const owned = new Set<string>();
  for (const file of usable) writeTranscriptFile(db, sessionId, file, owned);
  writeOtelFacts(db, sessionId, otel);
  return true;
}

// Drains the queue: one transaction per session, so a failed session keeps its old rows and its queue entry.
export function processUsageQueue(db: Database, now = Date.now()): number {
  // Sessions derived by an older transform go back in the queue. Purged sessions keep their rows, because their source is gone.
  db.query(
    `INSERT OR IGNORE INTO processing_queue (session_id, marked_at)
     SELECT session_id, ? FROM usage_session
     WHERE transform_version < ? AND source_purged_at IS NULL`,
  ).run(now, TRANSFORM_VERSION);
  const queued = db
    .query<
      { session_id: string },
      []
    >('SELECT session_id FROM processing_queue ORDER BY marked_at')
    .all();
  if (queued.length === 0) return 0;

  let rebuilt = 0;
  let failure: string | null = null;
  for (const { session_id: sessionId } of queued) {
    try {
      const done = db
        .transaction(() => {
          const changed = rebuildSession(db, sessionId);
          db.query('DELETE FROM processing_queue WHERE session_id = ?').run(
            sessionId,
          );
          return changed;
        })
        .immediate();
      if (done) rebuilt += 1;
    } catch (error) {
      failure ??= String(error);
      db.query(
        'UPDATE processing_queue SET attempts = attempts + 1, last_error = ? WHERE session_id = ?',
      ).run(String(error), sessionId);
    }
  }

  if (rebuilt > 0) rebuildReports(db);

  db.query(
    `INSERT INTO processing_run (transform_version, started_at, finished_at, status, sessions_rebuilt, error)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(
    TRANSFORM_VERSION,
    now,
    Date.now(),
    failure ? 'failed' : 'ok',
    rebuilt,
    failure,
  );
  return rebuilt;
}

// Usage rows age out with their session. report_ rows follow, because they are rebuilt from usage_.
export function pruneUsage(db: Database, days: number, now = Date.now()): void {
  db.query('DELETE FROM usage_session WHERE last_activity_at < ?').run(
    now - days * 86400000,
  );
}
