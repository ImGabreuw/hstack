import { existsSync, lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import type { Usage, UsageRow } from '@hstack/contracts/usage';
import type { Report } from '@hstack/contracts/report';
import type {
  ActivityKind,
  ActivityStatus,
  SessionActivity,
  SessionDetail,
  SessionPrompt,
} from '@hstack/contracts/session';
import { emptyReport, readReport } from './findings-read.ts';
import { telemetryDatabasePath } from './path.ts';

const DAY_MS = 86_400_000;

export type UsageFilters = {
  days: number;
  project: string | null;
  session: string | null;
};

export type ReportFilters = Pick<UsageFilters, 'days' | 'project'>;

type ActivityRow = {
  id: string;
  kind: ActivityKind;
  name: string;
  prompt_id: string | null;
  status: ActivityStatus;
  ended_at: number;
  duration_ms: number | null;
};

// Local calendar day, the key that the report_* tables use.
function dayOf(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function hasTable(database: DatabaseSync, name: string): boolean {
  return Boolean(
    database
      .prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?")
      .get(name),
  );
}

function activityOf(row: ActivityRow): SessionActivity {
  const durationMs = row.duration_ms;
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    detail: null,
    promptId: row.prompt_id,
    status: row.status,
    startedAt: row.ended_at - (durationMs ?? 0),
    endedAt: row.ended_at,
    durationMs,
  };
}

// Token sums over usage_request. Every aggregate reads the same columns, so totals and breakdowns agree.
const sums = `
  COUNT(*) AS requests,
  SUM(r.input_tokens) AS input,
  SUM(r.output_tokens) AS output,
  SUM(r.cache_write_tokens) AS cache_write,
  SUM(r.cache_read_tokens) AS cache_read,
  SUM(COALESCE(r.input_tokens, 0) + COALESCE(r.output_tokens, 0)
    + COALESCE(r.cache_write_tokens, 0) + COALESCE(r.cache_read_tokens, 0)) AS total,
  SUM(CASE WHEN r.input_tokens IS NULL OR r.output_tokens IS NULL
    OR r.cache_write_tokens IS NULL OR r.cache_read_tokens IS NULL
    THEN 1 ELSE 0 END) AS incomplete
`;

const emptyUsage: Usage = {
  totals: null,
  projects: [],
  sessions: [],
  prompts: [],
  skills: [],
  rules: [],
  agents: [],
  models: [],
  timeline: [],
  events: [],
  components: [],
  metricTokens: [],
  collector: { requestsLastAt: null, metricsLastAt: null, transcriptLastAt: null },
};

export class SqliteUsageRepository {
  private readonly path: string;

  constructor(directory: string) {
    this.path = telemetryDatabasePath(directory);
  }

  private openDatabase(): DatabaseSync | null {
    if (!existsSync(this.path)) return null;
    const stat = lstatSync(this.path);
    if (!stat.isFile() || stat.isSymbolicLink()) return null;

    return new DatabaseSync(this.path, { readOnly: true, timeout: 350 });
  }

  // One session's prompts and activities. Null when the session is unknown.
  readSession(sessionId: string): SessionDetail | null {
    const database = this.openDatabase();
    if (!database) return null;
    try {
      if (!hasTable(database, 'usage_session')) return null;
      const session = database
        .prepare(
          `SELECT CAST(project_id AS TEXT) AS project_id, title
           FROM usage_session WHERE session_id = ?`,
        )
        .get(sessionId) as
        | { project_id: string | null; title: string | null }
        | undefined;
      if (!session) return null;

      const totals = database
        .prepare(
          `SELECT COUNT(*) AS requests,
             COALESCE(SUM(input_tokens), 0) AS input,
             COALESCE(SUM(output_tokens), 0) AS output
           FROM usage_request WHERE session_id = ?`,
        )
        .get(sessionId) as { requests: number; input: number; output: number };

      const prompts = database
        .prepare(
          `SELECT r.prompt_id AS id,
             MIN(r.occurred_at) AS startedAt,
             MAX(r.occurred_at) AS endedAt,
             COUNT(*) AS requests,
             COALESCE(SUM(r.input_tokens), 0) AS input,
             COALESCE(SUM(r.output_tokens), 0) AS output
           FROM usage_request r
           WHERE r.session_id = ? AND r.prompt_id IS NOT NULL
           GROUP BY r.prompt_id
           ORDER BY startedAt`,
        )
        .all(sessionId) as SessionPrompt[];

      // Each source contributes its own activity kind. Duration-less rows are markers.
      const activities = (
        database
          .prepare(
            `SELECT 'tool:' || t.tool_use_id AS id, 'tool' AS kind, c.name AS name,
               t.prompt_id AS prompt_id, t.occurred_at AS ended_at, t.duration_ms AS duration_ms,
               CASE t.outcome WHEN 'success' THEN 'success'
                 WHEN 'failure' THEN 'failure'
                 WHEN 'rejected' THEN 'blocked' ELSE 'info' END AS status
             FROM usage_tool_call t
             JOIN usage_component c ON c.component_id = t.tool_component_id
             WHERE t.session_id = :session

             UNION ALL
             SELECT 'agent:' || th.thread_id, 'agent', c.name,
               NULL, th.ended_at, th.ended_at - th.started_at, 'info'
             FROM usage_thread th
             JOIN usage_component c ON c.component_id = th.agent_component_id
             WHERE th.session_id = :session AND th.kind = 'subagent' AND th.ended_at IS NOT NULL

             UNION ALL
             SELECT 'skill:' || i.invocation_id, 'skill', c.name,
               i.prompt_id, i.occurred_at, NULL, 'info'
             FROM usage_component_invocation i
             JOIN usage_component c ON c.component_id = i.component_id
             WHERE i.session_id = :session AND c.kind = 'skill'

             UNION ALL
             SELECT 'rule:' || i.item_id, 'rule', c.name,
               i.prompt_id, r.occurred_at, NULL, 'info'
             FROM usage_context_item i
             JOIN usage_component c ON c.component_id = i.component_id
             JOIN usage_request r ON r.thread_id = i.thread_id AND r.thread_seq = i.first_thread_seq
             WHERE c.kind = 'rule' AND r.session_id = :session

             UNION ALL
             SELECT 'hook:' || h.hook_run_id, 'hook', c.name,
               h.prompt_id, h.occurred_at, h.duration_ms, 'blocked'
             FROM usage_hook_run h
             JOIN usage_component c ON c.component_id = h.component_id
             WHERE h.session_id = :session AND h.blocking_count > 0

             UNION ALL
             SELECT 'error:' || e.error_id, 'error', COALESCE(e.status_code, 'API error'),
               e.prompt_id, e.occurred_at, e.duration_ms, 'failure'
             FROM usage_api_error e
             WHERE e.session_id = :session

             UNION ALL
             SELECT 'compaction:' || cp.compaction_id, 'compaction', 'compaction',
               cp.prompt_id, cp.occurred_at, cp.duration_ms,
               CASE cp.success WHEN 0 THEN 'failure' ELSE 'success' END
             FROM usage_compaction cp
             JOIN usage_thread th ON th.thread_id = cp.thread_id
             WHERE th.session_id = :session

             ORDER BY ended_at
             LIMIT 2000`,
          )
          .all({ session: sessionId }) as ActivityRow[]
      ).map(activityOf);

      const times = [
        ...prompts.flatMap((prompt) => [prompt.startedAt, prompt.endedAt]),
        ...activities.flatMap((item) => [item.startedAt, item.endedAt]),
      ];

      return {
        sessionId,
        projectId: session.project_id,
        title: session.title,
        startedAt: times.length ? Math.min(...times) : null,
        endedAt: times.length ? Math.max(...times) : null,
        totals: {
          requests: totals.requests,
          input: totals.input,
          output: totals.output,
        },
        prompts,
        activities,
      };
    } finally {
      database.close();
    }
  }

  // Findings and the measured distributions behind each threshold, for the Report screen.
  report({ days, project }: ReportFilters): Report {
    const database = this.openDatabase();
    if (!database) return emptyReport();
    try {
      if (!hasTable(database, 'report_finding')) return emptyReport();
      return readReport(database, { cutoff: Date.now() - days * DAY_MS, project });
    } finally {
      database.close();
    }
  }

  read({ days, project, session }: UsageFilters): Usage {
    const database = this.openDatabase();
    if (!database) return emptyUsage;
    try {
      if (!hasTable(database, 'usage_request')) return emptyUsage;

      const cutoff = Date.now() - days * DAY_MS;
      // Each request row joins its session, so project and session filters apply to every query.
      const from = `
        FROM usage_request r
        JOIN usage_session s ON s.session_id = r.session_id
      `;
      const where = `
        r.occurred_at >= :cutoff
        AND (:project IS NULL OR s.project_id = :project)
        AND (:session IS NULL OR r.session_id = :session)
      `;
      const args = { cutoff, project, session };
      // Grouped request sums. Joins and extra conditions are optional.
      const grouped = (
        select: string,
        groupBy: string,
        joins = '',
        extraWhere = '',
      ): UsageRow[] =>
        database
          .prepare(
            `SELECT ${select}, ${sums}, MAX(r.occurred_at) AS last_recorded_at
             ${from} ${joins}
             WHERE ${where} ${extraWhere}
             GROUP BY ${groupBy}
             ORDER BY total DESC
             LIMIT 200`,
          )
          .all(args) as UsageRow[];

      const events = database
        .prepare(
          `WITH ev AS (
             SELECT t.session_id, t.occurred_at AS recorded_at, 'tool' AS kind,
               c.name AS component, t.outcome AS status, t.duration_ms
             FROM usage_tool_call t
             JOIN usage_component c ON c.component_id = t.tool_component_id
             UNION ALL
             SELECT e.session_id, e.occurred_at, 'api_error',
               COALESCE(e.model, 'unknown model'), 'failure', e.duration_ms
             FROM usage_api_error e
             UNION ALL
             SELECT h.session_id, h.occurred_at, 'hook', c.name,
               CASE WHEN h.blocking_count > 0 THEN 'blocked'
                 WHEN h.error_count > 0 THEN 'failure' ELSE 'success' END,
               h.duration_ms
             FROM usage_hook_run h
             JOIN usage_component c ON c.component_id = h.component_id
             UNION ALL
             SELECT th.session_id, cp.occurred_at, 'compaction', 'compaction',
               CASE cp.success WHEN 0 THEN 'failure' WHEN 1 THEN 'success' ELSE 'unknown' END,
               cp.duration_ms
             FROM usage_compaction cp
             JOIN usage_thread th ON th.thread_id = cp.thread_id
           )
           SELECT ev.recorded_at, ev.kind, ev.component, ev.status, ev.duration_ms AS duration_ms
           FROM ev
           JOIN usage_session s ON s.session_id = ev.session_id
           WHERE ev.recorded_at >= :cutoff
             AND (:project IS NULL OR s.project_id = :project)
             AND (:session IS NULL OR ev.session_id = :session)
           ORDER BY ev.recorded_at DESC
           LIMIT 300`,
        )
        .all(args) as UsageRow[];

      // Daily component rollups. The session filter does not apply to them.
      const components = database
        .prepare(
          `SELECT c.kind AS kind, c.name AS component,
             SUM(d.invocations_by_user + d.invocations_by_model) AS invocations,
             SUM(d.carried_tokens) AS carried_tokens
           FROM report_component_daily d
           JOIN usage_component c ON c.component_id = d.component_id
           WHERE d.day >= :day AND (:project IS NULL OR d.project_id = :project)
           GROUP BY c.component_id
           ORDER BY carried_tokens DESC
           LIMIT 200`,
        )
        .all({ day: dayOf(cutoff), project }) as UsageRow[];

      // Native token totals are account-wide, so project and session filters do not apply.
      const metricTokens = database
        .prepare(
          `SELECT dimension, SUM(value) AS total, COUNT(*) AS points
           FROM usage_metric_point
           WHERE metric = 'claude_code.token.usage' AND end_at >= ?
           GROUP BY dimension`,
        )
        .all(cutoff) as UsageRow[];

      // Skills come from transcript invocations. OTel does not tag requests with the active skill, so requests are not counted per skill.
      const skillInvocations = database
        .prepare(
          `SELECT c.name AS skill_name,
             COUNT(*) AS invocations,
             SUM(CASE WHEN i.invoked_by = 'user' THEN 1 ELSE 0 END) AS by_user,
             COUNT(DISTINCT i.session_id) AS sessions,
             MAX(i.occurred_at) AS last_recorded_at
           FROM usage_component_invocation i
           JOIN usage_component c ON c.component_id = i.component_id
           JOIN usage_session s ON s.session_id = i.session_id
           WHERE c.kind = 'skill' AND i.occurred_at >= :cutoff
             AND (:project IS NULL OR s.project_id = :project)
             AND (:session IS NULL OR i.session_id = :session)
           GROUP BY c.name
           ORDER BY invocations DESC
           LIMIT 200`,
        )
        .all(args) as UsageRow[];
      // Context tokens a skill body kept loaded, counted on the request where it entered context.
      const skillCarried = new Map(
        (
          database
            .prepare(
              `SELECT c.name AS skill_name, SUM(i.carried_tokens) AS carried_tokens
               FROM usage_context_item i
               JOIN usage_component c ON c.component_id = i.component_id
               JOIN usage_request r ON r.thread_id = i.thread_id AND r.thread_seq = i.first_thread_seq
               JOIN usage_session s ON s.session_id = r.session_id
               WHERE i.category = 'skill_body' AND ${where}
               GROUP BY c.name`,
            )
            .all(args) as { skill_name: string; carried_tokens: number }[]
        ).map((row) => [row.skill_name, row.carried_tokens]),
      );
      const skills = skillInvocations.map((row) => ({
        ...row,
        carried_tokens: skillCarried.get(String(row.skill_name)) ?? 0,
      }));

      const receipts = database
        .prepare(
          `SELECT
             (SELECT MAX(occurred_at) FROM usage_request WHERE from_otel = 1) AS requests_last_at,
             (SELECT MAX(end_at) FROM usage_metric_point) AS metrics_last_at,
             (SELECT MAX(last_activity_at) FROM usage_session WHERE has_transcript = 1) AS transcript_last_at`,
        )
        .get() as {
        requests_last_at: number | null;
        metrics_last_at: number | null;
        transcript_last_at: number | null;
      };

      const totals = database
        .prepare(`SELECT ${sums} ${from} WHERE ${where}`)
        .get(args) as UsageRow | undefined;

      return {
        totals: totals ?? null,
        projects: database
          .prepare(
            `SELECT CAST(project_id AS TEXT) AS project_id, name, root_path
             FROM usage_project ORDER BY name`,
          )
          .all() as UsageRow[],
        sessions: grouped(
          'r.session_id AS session_id, CAST(s.project_id AS TEXT) AS project_id, s.title AS title',
          'r.session_id',
        ),
        prompts: grouped(
          'r.session_id AS session_id, r.prompt_id AS prompt_id, s.title AS title',
          'r.session_id, r.prompt_id',
          '',
          'AND r.prompt_id IS NOT NULL',
        ),
        skills,
        rules: database
          .prepare(
            `SELECT c.name AS rule, COUNT(*) AS loads
             FROM usage_context_item i
             JOIN usage_component c ON c.component_id = i.component_id
             JOIN usage_request r ON r.thread_id = i.thread_id AND r.thread_seq = i.first_thread_seq
             JOIN usage_session s ON s.session_id = r.session_id
             WHERE c.kind = 'rule' AND ${where}
             GROUP BY c.name
             ORDER BY loads DESC
             LIMIT 200`,
          )
          .all(args) as UsageRow[],
        agents: grouped(
          "COALESCE(c.name, 'outside any agent') AS agent_name",
          'agent_name',
          `LEFT JOIN usage_thread t ON t.thread_id = r.thread_id
           LEFT JOIN usage_component c ON c.component_id = t.agent_component_id`,
        ),
        models: grouped('r.model AS model, r.effort AS effort', 'r.model, r.effort'),
        timeline: database
          .prepare(
            `SELECT r.occurred_at AS recorded_at, r.model AS model,
               r.query_source AS query_source,
               r.input_tokens AS input_tokens,
               r.output_tokens AS output_tokens,
               r.cache_read_tokens AS cache_read_tokens
             ${from}
             WHERE ${where}
             ORDER BY r.occurred_at DESC
             LIMIT 300`,
          )
          .all(args) as UsageRow[],
        events,
        components,
        metricTokens,
        collector: {
          requestsLastAt: receipts.requests_last_at,
          metricsLastAt: receipts.metrics_last_at,
          transcriptLastAt: receipts.transcript_last_at,
        },
      };
    } finally {
      database.close();
    }
  }
}
