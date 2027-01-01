import type { Database } from 'bun:sqlite';
import { asNum, asObj, asStr, type OtelRecord } from './read.ts';
import { componentId } from './transcript-walk.ts';

// Query sources that belong to the conversation itself. Anything else is an auxiliary request.
export function queryClassOf(
  source: string | null,
  subagent: boolean,
): 'main' | 'subagent' | 'auxiliary' | 'unknown' {
  if (source === null) return 'unknown';
  if (subagent) return 'subagent';
  return source.startsWith('repl_main') ? 'main' : 'auxiliary';
}

function promptOrNull(db: Database, promptId: string | null): string | null {
  if (!promptId) return null;
  return db
    .query('SELECT 1 FROM usage_prompt WHERE prompt_id = ?')
    .get(promptId)
    ? promptId
    : null;
}

// The skill active while the request ran. Claude Code reports it on every api_request.
function activeSkill(
  db: Database,
  a: Record<string, unknown>,
  at: number,
): number | null {
  const skill = asStr(a['skill.name']);
  return skill ? componentId(db, 'skill', skill, at) : null;
}

function writeRequest(db: Database, sessionId: string, record: OtelRecord) {
  const a = record.attrs;
  const requestId = asStr(a.request_id) ?? asStr(a.client_request_id);
  if (!requestId || record.at === null) return;
  const skill = activeSkill(db, a, record.at);

  const existing = db
    .query('SELECT 1 FROM usage_request WHERE request_id = ?')
    .get(requestId);
  if (existing) {
    // The transcript wrote this request. OTel adds the timing and marks it seen by both sources.
    db.query(
      `UPDATE usage_request SET from_otel = 1,
         duration_ms = coalesce(duration_ms, ?),
         query_source = coalesce(query_source, ?),
         effort = coalesce(effort, ?),
         status = coalesce(status, ?),
         skill_component_id = coalesce(skill_component_id, ?)
       WHERE request_id = ?`,
    ).run(
      asNum(a.duration_ms),
      asStr(a.query_source),
      asStr(a.effort),
      asStr(a.request_status),
      skill,
      requestId,
    );
    return;
  }

  db.query(
    `INSERT OR IGNORE INTO usage_request (request_id, session_id, prompt_id, model, effort, query_source,
       query_class, skill_component_id, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens,
       duration_ms, status, occurred_at, from_otel, from_transcript)
     VALUES ($id, $session, $prompt, $model, $effort, $source, $class, $skill, $input, $output, $read, $write,
       $duration, $status, $at, 1, 0)`,
  ).run({
    $id: requestId,
    $session: sessionId,
    $prompt: promptOrNull(db, asStr(a['prompt.id'])),
    $model: asStr(a.model),
    $effort: asStr(a.effort),
    $source: asStr(a.query_source),
    $class: queryClassOf(asStr(a.query_source), false),
    $skill: skill,
    $input: asNum(a.input_tokens),
    $output: asNum(a.output_tokens),
    $read: asNum(a.cache_read_tokens),
    $write: asNum(a.cache_creation_tokens),
    $duration: asNum(a.duration_ms),
    $status: asStr(a.request_status),
    $at: record.at,
  });
}

function writeMetric(db: Database, sessionId: string, record: OtelRecord) {
  const point = asObj(record.payload.dataPoint);
  const start = asNum(point.startTimeUnixNano);
  const value = asNum(point.asInt) ?? asNum(point.asDouble);
  if (start === null || value === null || record.at === null) return;
  db.query(
    `INSERT OR IGNORE INTO usage_metric_point (point_id, metric, dimension, session_id, model, query_class,
       start_at, end_at, value)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    record.recordHash,
    record.name,
    asStr(record.attrs.type),
    sessionId,
    asStr(record.attrs.model),
    queryClassOf(asStr(record.attrs.query_source), false),
    Math.floor(start / 1e6),
    record.at,
    value,
  );
}

function writeLog(db: Database, sessionId: string, record: OtelRecord) {
  const a = record.attrs;
  const at = record.at ?? 0;
  const prompt = promptOrNull(db, asStr(a['prompt.id']));

  switch (record.name) {
    case 'api_request':
      writeRequest(db, sessionId, record);
      return;
    case 'tool_result': {
      const toolUseId = asStr(a.tool_use_id);
      if (!toolUseId) return;
      const success = a.success === true || a.success === 'true';
      const failed = a.success === false || a.success === 'false';
      db.query(
        `UPDATE usage_tool_call SET duration_ms = coalesce(duration_ms, ?),
           outcome = CASE WHEN outcome = 'unknown' AND ? THEN 'success'
                          WHEN outcome = 'unknown' AND ? THEN 'failure' ELSE outcome END
         WHERE tool_use_id = ?`,
      ).run(asNum(a.duration_ms), success ? 1 : 0, failed ? 1 : 0, toolUseId);
      return;
    }
    case 'tool_decision': {
      const toolUseId = asStr(a.tool_use_id);
      if (toolUseId)
        db.query(
          'UPDATE usage_tool_call SET decision_source = coalesce(decision_source, ?) WHERE tool_use_id = ?',
        ).run(asStr(a.source), toolUseId);
      return;
    }
    case 'hook_execution_complete':
      db.query(
        `INSERT OR IGNORE INTO usage_hook_run (hook_run_id, session_id, prompt_id, component_id, hook_event,
           hook_count, blocking_count, error_count, duration_ms, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ).run(
        record.recordHash,
        sessionId,
        prompt,
        componentId(db, 'hook', asStr(a.hook_event) ?? 'unknown', at),
        asStr(a.hook_event) ?? 'unknown',
        asNum(a.num_hooks),
        asNum(a.num_blocking),
        asNum(a.num_errors),
        asNum(a.total_duration_ms),
        at,
      );
      return;
    case 'api_error':
      db.query(
        `INSERT OR IGNORE INTO usage_api_error (error_id, session_id, prompt_id, request_id, model, status_code,
           retries_exhausted, duration_ms, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)`,
      ).run(
        record.recordHash,
        sessionId,
        prompt,
        asStr(a.request_id),
        asStr(a.model),
        asStr(a.status_code),
        asNum(a.duration_ms),
        at,
      );
      return;
    case 'api_retries_exhausted':
      db.query(
        `INSERT OR IGNORE INTO usage_api_error (error_id, session_id, prompt_id, retries_exhausted, duration_ms, occurred_at)
         VALUES (?, ?, ?, 1, ?, ?)`,
      ).run(
        record.recordHash,
        sessionId,
        prompt,
        asNum(a.total_retry_duration_ms),
        at,
      );
      return;
    case 'skill_activated': {
      // Only user-started skills. A model-started skill already has a Skill tool call in the transcript.
      const skill = asStr(a['skill.name']);
      const trigger = asStr(a.invocation_trigger) ?? '';
      if (!skill || !/user/i.test(trigger)) return;
      db.query(
        `INSERT OR IGNORE INTO usage_component_invocation (invocation_id, session_id, thread_id, prompt_id,
           component_id, tool_use_id, invoked_by, occurred_at)
         VALUES (?, ?, ?, ?, ?, NULL, 'user', ?)`,
      ).run(
        record.recordHash,
        sessionId,
        sessionId,
        prompt,
        componentId(db, 'skill', skill, at),
        at,
      );
      return;
    }
    case 'compaction':
      // Matches the transcript compaction written nearest in time.
      db.query(
        `UPDATE usage_compaction SET success = ?, duration_ms = coalesce(duration_ms, ?)
         WHERE compaction_id = (
           SELECT compaction_id FROM usage_compaction WHERE thread_id = ?
           ORDER BY abs(occurred_at - ?) LIMIT 1)`,
      ).run(
        a.success === true || a.success === 'true' ? 1 : 0,
        asNum(a.duration_ms),
        sessionId,
        at,
      );
      return;
  }
}

// Adds OTel facts for one session. Runs after the transcript walk, so it can update its rows.
export function writeOtelFacts(
  db: Database,
  sessionId: string,
  records: OtelRecord[],
): void {
  for (const record of records) {
    if (record.signal === 'metric') writeMetric(db, sessionId, record);
    else writeLog(db, sessionId, record);
  }
}
