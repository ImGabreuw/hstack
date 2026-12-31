import { existsSync, lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Usage, UsageRow } from '@hstack/contracts/usage';
import type {
  ActivityKind,
  ActivityStatus,
  SessionActivity,
  SessionDetail,
  SessionTurn,
} from '@hstack/contracts/session';
import { stateDatabasePath } from './path.ts';

type ActivityRow = {
  id: string;
  kind: string;
  component: string | null;
  status: string | null;
  detail: string | null;
  turn_id: string | null;
  duration_ms: number | null;
  recorded_at: number;
};

// Maps stored telemetry rows to activities. Rows outside this list are not shown in the timeline.
function activityOf(row: ActivityRow): SessionActivity | null {
  const shape = (
    kind: ActivityKind,
    status: ActivityStatus,
  ): SessionActivity => ({
    id: row.id,
    kind,
    name: row.component ?? row.kind,
    detail: row.detail,
    turnId: row.turn_id,
    status,
    startedAt: row.recorded_at - (row.duration_ms ?? 0),
    endedAt: row.recorded_at,
    durationMs: row.duration_ms,
  });
  const failed = row.status === 'failure' ? 'failure' : 'success';

  switch (row.kind) {
    case 'tool_result':
      return shape('tool', failed);
    case 'subagent_completed':
      return shape('agent', 'info');
    case 'skill_activated':
      return shape('skill', 'info');
    case 'instruction_load':
      return shape('rule', 'info');
    case 'compaction':
      return shape('compaction', failed);
    case 'api_error':
      return shape('error', 'failure');
    case 'hook_execution_complete':
      return row.status === 'blocked' ? shape('hook', 'blocked') : null;
    default:
      return null;
  }
}

function hasTable(database: DatabaseSync, name: string): boolean {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(name),
  );
}

// Titles come from the hook state database, which the Explorer never writes.
function sessionTitles(database: DatabaseSync): Map<string, string> {
  if (!hasTable(database, 'session_titles')) return new Map();

  return new Map(
    database
      .prepare('SELECT session_id, title FROM session_titles')
      .all()
      .map((row) => [String(row.session_id), String(row.title)]),
  );
}

function withTitles(rows: UsageRow[], database: DatabaseSync): UsageRow[] {
  const titles = sessionTitles(database);

  return rows.map((row) => ({
    ...row,
    title: titles.get(String(row.session_id)) ?? null,
  }));
}

export type UsageFilters = {
  days: number;
  project: string | null;
  session: string | null;
};

export class SqliteUsageRepository {
  private readonly path: string;

  constructor(directory: string) {
    this.path = stateDatabasePath(directory);
  }

  private openDatabase(): DatabaseSync | null {
    if (!existsSync(this.path)) return null;
    const stat = lstatSync(this.path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;

    return new DatabaseSync(this.path, { readOnly: true, timeout: 350 });
  }

  // Timeline of one session. Null when the session has no telemetry at all.
  readSession(sessionId: string): SessionDetail | null {
    const database = this.openDatabase();
    if (!database) return null;
    try {
      const project = database
        .prepare(
          'SELECT project_id FROM telemetry_sessions WHERE session_id = ?',
        )
        .get(sessionId) as { project_id: string } | undefined;
      const totals = database
        .prepare(
          `
            SELECT COUNT(*) requests,
              COALESCE(SUM(input_tokens), 0) input,
              COALESCE(SUM(output_tokens), 0) output
            FROM model_requests WHERE session_id = ?
          `,
        )
        .get(sessionId) as { requests: number; input: number; output: number };
      const rows = database
        .prepare(
          `
            SELECT id, kind, component, status, detail, turn_id, duration_ms, recorded_at
            FROM telemetry_events
            WHERE session_id = ?
              AND (kind IN ('tool_result', 'subagent_completed', 'skill_activated',
                'instruction_load', 'compaction', 'api_error')
                OR (kind = 'hook_execution_complete' AND status = 'blocked'))
            ORDER BY recorded_at
            LIMIT 2000
          `,
        )
        .all(sessionId) as ActivityRow[];
      if (!project && totals.requests === 0 && rows.length === 0) return null;

      const turns = database
        .prepare(
          `
            SELECT turn_id id, MIN(recorded_at) startedAt, MAX(recorded_at) endedAt,
              COUNT(*) requests,
              COALESCE(SUM(input_tokens), 0) input,
              COALESCE(SUM(output_tokens), 0) output
            FROM model_requests
            WHERE session_id = ? AND turn_id IS NOT NULL
            GROUP BY turn_id
            ORDER BY startedAt
          `,
        )
        .all(sessionId) as SessionTurn[];
      const activities = rows.flatMap((row) => activityOf(row) ?? []);
      const times = [
        ...turns.flatMap((turn) => [turn.startedAt, turn.endedAt]),
        ...activities.flatMap((item) => [item.startedAt, item.endedAt]),
      ];
      const title = sessionTitles(database).get(sessionId) ?? null;

      return {
        sessionId,
        projectId: project?.project_id ?? null,
        title,
        startedAt: times.length ? Math.min(...times) : null,
        endedAt: times.length ? Math.max(...times) : null,
        totals: {
          requests: totals.requests,
          input: totals.input,
          output: totals.output,
        },
        turns,
        activities,
      };
    } finally {
      database.close();
    }
  }

  read({ days, project, session }: UsageFilters): Usage {
    const empty: Usage = {
      totals: null,
      projects: [],
      sessions: [],
      turns: [],
      skills: [],
      rules: [],
      agents: [],
      models: [],
      timeline: [],
      events: [],
      components: [],
      diagnostics: [],
      metricTokens: [],
      subscription: [],
      collector: { logsLastAt: null, metricsLastAt: null, quotaLastAt: null },
    };

    const database = this.openDatabase();
    if (!database) return empty;
    try {
      if (
        !database
          .prepare(
            "SELECT name FROM sqlite_master WHERE type='view' AND name='observed_requests'",
          )
          .get()
      )
        return empty;

      const cutoff = Date.now() - days * 86400000;
      const args = [cutoff, project, project, session, session] as const;
      const where = `
        recorded_at >= ?
        AND (? IS NULL OR project_id = ?)
        AND (? IS NULL OR session_id = ?)
      `;
      const eventWhere = `
        e.recorded_at >= ?
        AND (? IS NULL OR s.project_id = ?)
        AND (? IS NULL OR e.session_id = ?)
      `;
      const sums = [
        'COUNT(*) requests',
        'SUM(input_tokens) input',
        'SUM(output_tokens) output',
        'SUM(cache_creation_tokens) cache_write',
        'SUM(cache_read_tokens) cache_read',
        'SUM(COALESCE(input_tokens, 0) + COALESCE(output_tokens, 0) + COALESCE(cache_creation_tokens, 0) + COALESCE(cache_read_tokens, 0)) total',
        'SUM(CASE WHEN input_tokens IS NULL OR output_tokens IS NULL OR cache_creation_tokens IS NULL OR cache_read_tokens IS NULL THEN 1 ELSE 0 END) incomplete',
      ].join(', ');
      const rows = (group: string, groupBy = group): UsageRow[] =>
        database
          .prepare(
            `
              SELECT ${group}, ${sums}, MAX(recorded_at) last_recorded_at
              FROM observed_requests
              WHERE ${where}
              GROUP BY ${groupBy}
              ORDER BY total DESC
              LIMIT 200
            `,
          )
          .all(...args);
      const events = database
        .prepare(
          `
            SELECT e.*, s.project_id
            FROM telemetry_events e
            LEFT JOIN telemetry_sessions s USING (session_id)
            WHERE ${eventWhere}
            ORDER BY e.recorded_at DESC
            LIMIT 300
          `,
        )
        .all(...args);
      const components = database
        .prepare(
          `
            SELECT kind, component, status, COUNT(*) count, AVG(duration_ms) duration
            FROM telemetry_events e
            LEFT JOIN telemetry_sessions s USING (session_id)
            WHERE ${eventWhere}
            GROUP BY kind, component, status
            ORDER BY count DESC
            LIMIT 500
          `,
        )
        .all(...args);
      const diagnostics = database
        .prepare(
          `
            SELECT e.component, e.kind, COUNT(*) count
            FROM telemetry_events e
            LEFT JOIN telemetry_sessions s USING (session_id)
            WHERE ${eventWhere}
              AND e.fingerprint IS NOT NULL
              AND e.kind IN ('tool_invocation', 'context_injection')
              AND (e.status IS NULL OR e.status != 'attempt')
            GROUP BY e.session_id, e.component, e.kind, e.fingerprint
            HAVING COUNT(*) >= 5
            ORDER BY count DESC
            LIMIT 50
          `,
        )
        .all(...args);

      // Token totals come from native metrics, the authoritative source. They are account-wide, so project and session filters do not apply.
      const metricTokens = database
        .prepare(
          `
            SELECT dimension, SUM(value) total, COUNT(*) points
            FROM metric_points
            WHERE metric = 'claude_code.token.usage' AND end_ms >= ?
            GROUP BY dimension
          `,
        )
        .all(cutoff);
      const subscription = database
        .prepare(
          `
            SELECT q.window, q.used_percentage, q.resets_at, q.observed_at
            FROM quota_samples q
            JOIN (
              SELECT window, MAX(observed_at) latest
              FROM quota_samples WHERE profile = 'default' GROUP BY window
            ) l ON q.window = l.window AND q.observed_at = l.latest
            WHERE q.profile = 'default'
          `,
        )
        .all();
      const receipts = database
        .prepare(
          `
            SELECT
              (SELECT MAX(recorded_at) FROM model_requests) logs_last_at,
              (SELECT MAX(received_at) FROM metric_points) metrics_last_at,
              (SELECT MAX(observed_at) FROM quota_samples) quota_last_at
          `,
        )
        .get() as {
        logs_last_at: number | null;
        metrics_last_at: number | null;
        quota_last_at: number | null;
      };

      return {
        totals:
          database
            .prepare(`SELECT ${sums} FROM observed_requests WHERE ${where}`)
            .get(...args) ?? null,
        projects: database
          .prepare(
            'SELECT DISTINCT project_id FROM telemetry_sessions ORDER BY project_id',
          )
          .all(),
        sessions: withTitles(rows('session_id, project_id'), database),
        turns: withTitles(rows('session_id,turn_id'), database),
        skills: rows(
          "COALESCE(skill_id, 'outside any skill') skill_name",
          'skill_name',
        ),
        rules: database
          .prepare(
            `
              SELECT e.component rule, e.detail load_reason, COUNT(*) loads
              FROM telemetry_events e
              LEFT JOIN telemetry_sessions s USING (session_id)
              WHERE e.kind = 'instruction_load' AND ${eventWhere}
              GROUP BY e.component, e.detail
              ORDER BY loads DESC
              LIMIT 200
            `,
          )
          .all(...args),
        agents: rows(
          "COALESCE(agent_id, 'outside any agent') agent_name",
          'agent_name',
        ),
        models: rows('model,effort'),
        timeline: database
          .prepare(
            `
              SELECT recorded_at, model, query_source,
                COALESCE(skill_id, 'outside any skill') skill_name, turn_id,
                input_tokens, output_tokens, cache_read_tokens, cache_creation_tokens
              FROM observed_requests
              WHERE ${where}
              ORDER BY recorded_at DESC
              LIMIT 300
            `,
          )
          .all(...args),
        events,
        components,
        diagnostics,
        metricTokens,
        subscription,
        collector: {
          logsLastAt: receipts.logs_last_at,
          metricsLastAt: receipts.metrics_last_at,
          quotaLastAt: receipts.quota_last_at,
        },
      };
    } finally {
      database.close();
    }
  }
}
