import type { DatabaseSync } from 'node:sqlite';
import { detectorNames, detectors, type DetectorName } from '@hstack/contracts/findings';
import type { Report, ReportDetector, ReportFinding } from '@hstack/contracts/report';
import { histogram } from './histogram.ts';

const TOP_LIMIT = 10;

export type ReportWindow = { cutoff: number; project: string | null };

type FindingRow = {
  finding_id: string;
  detector: string;
  session_id: string | null;
  session_title: string | null;
  component_name: string | null;
  occurrences: number;
  estimated_tokens: number | null;
  window_start: number;
  window_end: number;
  evidence: string;
};

// One value per unit of each measured threshold. Every query takes :cutoff and :project.
const sampleSql: Partial<Record<DetectorName, string>> = {
  heavy_initial_context: `SELECT rs.baseline_context_tokens AS value
    FROM report_session rs JOIN usage_session s ON s.session_id = rs.session_id
    WHERE rs.baseline_context_tokens IS NOT NULL AND s.last_activity_at >= :cutoff
      AND (:project IS NULL OR s.project_id = :project)`,
  large_tool_result_kept: `SELECT i.attributed_tokens AS value
    FROM usage_context_item i
    JOIN usage_thread t ON t.thread_id = i.thread_id
    JOIN usage_session s ON s.session_id = t.session_id
    WHERE i.category = 'tool_result' AND s.last_activity_at >= :cutoff
      AND (:project IS NULL OR s.project_id = :project)`,
  verbose_hook_context: `SELECT i.chars AS value
    FROM usage_context_item i
    JOIN usage_thread t ON t.thread_id = i.thread_id
    JOIN usage_session s ON s.session_id = t.session_id
    WHERE i.category = 'hook_context' AND i.chars IS NOT NULL AND s.last_activity_at >= :cutoff
      AND (:project IS NULL OR s.project_id = :project)`,
  cache_rebuilt_mid_session: `SELECT r.cache_write_tokens AS value
    FROM usage_request r JOIN usage_session s ON s.session_id = r.session_id
    WHERE r.query_class = 'main' AND r.cache_write_tokens IS NOT NULL AND r.occurred_at >= :cutoff
      AND (:project IS NULL OR s.project_id = :project)`,
  prolonged_high_context: `SELECT r.context_tokens AS value
    FROM usage_request r JOIN usage_session s ON s.session_id = r.session_id
    WHERE r.query_class = 'main' AND r.context_tokens IS NOT NULL AND r.occurred_at >= :cutoff
      AND (:project IS NULL OR s.project_id = :project)`,
};

const bySizeDescending = (a: ReportFinding, b: ReportFinding) =>
  (b.estimatedTokens ?? -1) - (a.estimatedTokens ?? -1);

function summarize(name: DetectorName, findings: ReportFinding[], values: number[]): ReportDetector {
  const sizes = findings.flatMap((finding) => (finding.estimatedTokens === null ? [] : [finding.estimatedTokens]));
  const distribution = detectors[name].distribution;

  return {
    name,
    findings: findings.length,
    // No finding with a size means no total. A sum of nothing would read as a measured zero.
    estimatedTokens: sizes.length === 0 ? null : sizes.reduce((total, size) => total + size, 0),
    top: [...findings].sort(bySizeDescending).slice(0, TOP_LIMIT),
    histogram: distribution ? histogram(values, distribution.threshold) : null,
  };
}

// The report when there is no telemetry yet: every detector, with nothing in it.
export function emptyReport(): Report {
  return { detectors: detectorNames.map((name) => summarize(name, [], [])) };
}

function toFinding(row: FindingRow): ReportFinding {
  return {
    findingId: row.finding_id,
    sessionId: row.session_id,
    sessionTitle: row.session_title,
    componentName: row.component_name,
    occurrences: row.occurrences,
    estimatedTokens: row.estimated_tokens,
    windowStart: row.window_start,
    windowEnd: row.window_end,
    evidence: JSON.parse(row.evidence) as ReportFinding['evidence'],
  };
}

// A finding counts in the window when it ended inside it. The project filter reads the finding's own
// project, else its session's. Component findings have neither, so they show only without a project filter.
export function readReport(database: DatabaseSync, { cutoff, project }: ReportWindow): Report {
  const rows = database
    .prepare(
      `SELECT f.finding_id, f.detector, f.session_id, s.title AS session_title,
         c.name AS component_name, f.occurrences, f.estimated_tokens,
         f.window_start, f.window_end, f.evidence
       FROM report_finding f
       LEFT JOIN usage_session s ON s.session_id = f.session_id
       LEFT JOIN usage_component c ON c.component_id = f.component_id
       WHERE f.window_end >= :cutoff
         AND (:project IS NULL OR COALESCE(f.project_id, s.project_id) = :project)`,
    )
    .all({ cutoff, project }) as FindingRow[];

  const byDetector = new Map<string, ReportFinding[]>();
  for (const row of rows) {
    byDetector.set(row.detector, [...(byDetector.get(row.detector) ?? []), toFinding(row)]);
  }

  return {
    detectors: detectorNames.map((name) => {
      const sql = sampleSql[name];
      const values = sql
        ? (database.prepare(sql).all({ cutoff, project }) as { value: number }[]).map((row) => row.value)
        : [];
      return summarize(name, byDetector.get(name) ?? [], values);
    }),
  };
}
