import type {
  ContextSample,
  EventRow,
  MetricPoint,
  QuotaSample,
  RequestRow,
} from '@harness/contracts/telemetry';
import { Store } from './bun.ts';

const CONTEXT_COALESCE_MS = 30_000;

export function writeBatch(
  store: Store,
  requests: RequestRow[],
  events: EventRow[],
  project?: { session: string; id: string; time: number },
) {
  store.db
    .transaction(() => {
      if (project)
        store.db
          .query(
            `INSERT INTO telemetry_sessions VALUES (?,?,?)
             ON CONFLICT(session_id) DO UPDATE SET project_id=excluded.project_id, updated_at=excluded.updated_at
             WHERE excluded.updated_at>=telemetry_sessions.updated_at`,
          )
          .run(project.session, project.id, project.time);
      const request = store.db.query(
        `INSERT OR IGNORE INTO model_requests (id, session_id, turn_id, model, effort, query_source, skill_id, agent_id, status,
           input_tokens, output_tokens, cache_creation_tokens, cache_read_tokens, duration_ms, recorded_at, app_version)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const r of requests)
        request.run(
          r.id,
          r.session,
          r.turn,
          r.model,
          r.effort,
          r.query,
          r.skill,
          r.agent,
          r.status,
          r.input,
          r.output,
          r.write,
          r.read,
          r.duration,
          r.time,
          r.appVersion,
        );
      const event = store.db.query(
        `INSERT OR IGNORE INTO telemetry_events (id, session_id, turn_id, kind, component, status, detail, request_id, duration_ms, recorded_at, app_version)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const e of events)
        event.run(
          e.id,
          e.session,
          e.turn ?? null,
          e.kind,
          e.component ?? null,
          e.status ?? null,
          e.detail ?? null,
          e.requestId ?? null,
          e.duration ?? null,
          e.time,
          e.appVersion ?? null,
        );
    })
    .immediate();
}

export function writeMetricPoints(
  store: Store,
  points: MetricPoint[],
  receivedAt = Date.now(),
) {
  store.db
    .transaction(() => {
      const point = store.db.query(
        `INSERT OR IGNORE INTO metric_points (id, metric, dimension, session_id, model, query_source, effort, app_version,
           start_ms, end_ms, value, received_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
      );
      for (const p of points)
        point.run(
          p.id,
          p.metric,
          p.dimension,
          p.session,
          p.model,
          p.query,
          p.effort,
          p.appVersion,
          p.start,
          p.end,
          p.value,
          receivedAt,
        );
    })
    .immediate();
}

// Same coalescing rule as context: a status line refresh only adds a row when the value changes or the window elapses.
export function writeQuotaSample(store: Store, sample: QuotaSample): boolean {
  const last = store.db
    .query<
      { observed_at: number; used_percentage: number; resets_at: number },
      [string, string]
    >('SELECT observed_at, used_percentage, resets_at FROM quota_samples WHERE profile=? AND window=? ORDER BY observed_at DESC LIMIT 1')
    .get(sample.profile, sample.window);
  if (
    last &&
    sample.observedAt - last.observed_at < CONTEXT_COALESCE_MS &&
    last.used_percentage === sample.usedPercentage &&
    last.resets_at === sample.resetsAt
  )
    return false;
  store.db
    .query(
      'INSERT OR IGNORE INTO quota_samples (profile, window, used_percentage, resets_at, observed_at) VALUES (?,?,?,?,?)',
    )
    .run(
      sample.profile,
      sample.window,
      sample.usedPercentage,
      sample.resetsAt,
      sample.observedAt,
    );
  return true;
}

// Writes at most one row per session per coalescing window, and only when the value changes or the window elapses.
export function recordContextSample(
  store: Store,
  sample: ContextSample,
): boolean {
  const last = store.db
    .query<
      { observed_at: number; used_percentage: number | null },
      [string]
    >('SELECT observed_at, used_percentage FROM context_samples WHERE session_id=? ORDER BY observed_at DESC LIMIT 1')
    .get(sample.session);
  if (
    last &&
    sample.observedAt - last.observed_at < CONTEXT_COALESCE_MS &&
    last.used_percentage === sample.usedPercentage
  )
    return false;
  store.db
    .query(
      `INSERT OR IGNORE INTO context_samples (session_id, observed_at, model, used_percentage, window_size,
         total_input_tokens, cache_read_tokens, cache_creation_tokens)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run(
      sample.session,
      sample.observedAt,
      sample.model,
      sample.usedPercentage,
      sample.windowSize,
      sample.totalInput,
      sample.cacheRead,
      sample.cacheCreation,
    );
  return true;
}

export function pruneTelemetry(store: Store, days: number, now = Date.now()) {
  const cutoff = now - days * 86400000;
  store.db
    .transaction(() => {
      store.db
        .query('DELETE FROM model_requests WHERE recorded_at < ?')
        .run(cutoff);
      store.db
        .query('DELETE FROM telemetry_events WHERE recorded_at < ?')
        .run(cutoff);
      store.db
        .query('DELETE FROM metric_points WHERE received_at < ?')
        .run(cutoff);
      store.db
        .query('DELETE FROM quota_samples WHERE observed_at < ?')
        .run(cutoff);
      store.db
        .query('DELETE FROM context_samples WHERE observed_at < ?')
        .run(cutoff);
      store.db
        .query(
          `DELETE FROM telemetry_sessions WHERE updated_at < ?
           AND NOT EXISTS (SELECT 1 FROM model_requests WHERE session_id=telemetry_sessions.session_id)
           AND NOT EXISTS (SELECT 1 FROM telemetry_events WHERE session_id=telemetry_sessions.session_id)
           AND NOT EXISTS (SELECT 1 FROM context_samples WHERE session_id=telemetry_sessions.session_id)`,
        )
        .run(cutoff);
    })
    .immediate();
}
