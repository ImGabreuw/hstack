import type { Database } from 'bun:sqlite';
import { DETECTOR_VERSION, THRESHOLDS, type DetectorName } from '@hstack/contracts/findings';
import { tokensOf } from './estimate.ts';

export type Finding = {
  detector: DetectorName;
  // Unique within one detector. The stored finding_id is detector:key.
  key: string;
  scope: 'session' | 'component' | 'project';
  sessionId: string | null;
  componentId: number | null;
  projectId: number | null;
  windowStart: number;
  windowEnd: number;
  occurrences: number;
  // Upper bound on what removing the cause could save. Context costs count every request after the first one that needed the content.
  // Null when the sizes needed for the estimate are not in the source.
  estimatedTokens: number | null;
  evidence: Record<string, string | number>;
};

function groupBy<T, K>(rows: T[], keyOf: (row: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();
  for (const row of rows) {
    const key = keyOf(row);
    groups.set(key, [...(groups.get(key) ?? []), row]);
  }
  return groups;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

// No size in the source means no estimate. Zero would read as a measured zero.
const estimateOrNull = (values: number[]) => (values.length === 0 ? null : sum(values));

export type ListingRow = {
  componentId: number;
  kind: string;
  name: string;
  sessionId: string;
  listingChars: number | null;
  requests: number;
  listedAt: number;
};

// A skill or agent listed in many sessions and never invoked. Its description was sent with every request of those threads.
export function listedNeverInvoked(
  listings: ListingRow[],
  invocations: Map<number, number>,
): Finding[] {
  const findings: Finding[] = [];
  for (const [componentId, rows] of groupBy(listings, (row) => row.componentId)) {
    if ((invocations.get(componentId) ?? 0) > 0) continue;
    const sessions = new Set(rows.map((row) => row.sessionId));
    if (sessions.size < THRESHOLDS.listedMinSessions) continue;
    const first = rows[0]!;
    findings.push({
      detector: 'listed_never_invoked',
      key: String(componentId),
      scope: 'component',
      sessionId: null,
      componentId,
      projectId: null,
      windowStart: Math.min(...rows.map((row) => row.listedAt)),
      windowEnd: Math.max(...rows.map((row) => row.listedAt)),
      occurrences: sessions.size,
      estimatedTokens: estimateOrNull(
        rows.flatMap((row) =>
          row.listingChars === null ? [] : [tokensOf(row.listingChars) * row.requests],
        ),
      ),
      evidence: { name: first.name, kind: first.kind, sessions: sessions.size },
    });
  }
  return findings;
}

export type ToolResultRow = {
  itemId: number;
  sessionId: string;
  toolName: string;
  attributedTokens: number;
  requests: number;
  firstAt: number;
  lastAt: number;
};

// A tool result that stayed in context for many requests after the one that needed it.
export function largeToolResultKept(items: ToolResultRow[]): Finding[] {
  return items
    .filter(
      (item) =>
        item.attributedTokens >= THRESHOLDS.largeResultMinTokens &&
        item.requests >= THRESHOLDS.largeResultMinRequests,
    )
    .map((item) => ({
      detector: 'large_tool_result_kept',
      key: String(item.itemId),
      scope: 'session',
      sessionId: item.sessionId,
      componentId: null,
      projectId: null,
      windowStart: item.firstAt,
      windowEnd: item.lastAt,
      occurrences: 1,
      estimatedTokens: item.attributedTokens * (item.requests - 1),
      evidence: {
        tool: item.toolName,
        resultTokens: item.attributedTokens,
        requests: item.requests,
      },
    }));
}

export type FileAccessRow = {
  sessionId: string;
  resourceId: number;
  locator: string;
  access: 'read' | 'write';
  occurredAt: number;
  resultChars: number;
};

// A file read again with no write in between. The second and later reads added the same content to context again.
export function fileRereadUnchanged(accesses: FileAccessRow[]): Finding[] {
  const findings: Finding[] = [];
  for (const rows of groupBy(accesses, (row) => `${row.sessionId}:${row.resourceId}`).values()) {
    const ordered = [...rows].sort((a, b) => a.occurredAt - b.occurredAt);
    let readsSinceWrite = 0;
    let rereads = 0;
    let rereadChars = 0;
    let reads = 0;
    for (const row of ordered) {
      if (row.access === 'write') {
        readsSinceWrite = 0;
        continue;
      }
      reads += 1;
      if (readsSinceWrite > 0) {
        rereads += 1;
        rereadChars += row.resultChars;
      }
      readsSinceWrite += 1;
    }
    if (rereads < THRESHOLDS.rereadMinCount) continue;
    const first = ordered[0]!;
    const last = ordered[ordered.length - 1]!;
    findings.push({
      detector: 'file_reread_unchanged',
      key: `${first.sessionId}:${first.resourceId}`,
      scope: 'session',
      sessionId: first.sessionId,
      componentId: null,
      projectId: null,
      windowStart: first.occurredAt,
      windowEnd: last.occurredAt,
      occurrences: rereads,
      estimatedTokens: rereadChars === 0 ? null : tokensOf(rereadChars),
      evidence: { file: first.locator, reads, rereads },
    });
  }
  return findings;
}

export type RequestRow = {
  requestId: string;
  sessionId: string;
  threadId: string;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  contextTokens: number;
  occurredAt: number;
};

// Main-thread requests in thread order. A request is compared with the one before it in the array when both share a thread.
export function cacheRebuiltMidSession(requests: RequestRow[]): Finding[] {
  const findings: Finding[] = [];
  for (let index = 1; index < requests.length; index += 1) {
    const previous = requests[index - 1]!;
    const row = requests[index]!;
    if (previous.threadId !== row.threadId) continue;
    if (row.cacheWriteTokens < THRESHOLDS.cacheRebuildMinWriteTokens) continue;
    // Reads under half of the previous context means most of the prefix was written again.
    if (row.cacheReadTokens * 2 >= previous.contextTokens) continue;
    findings.push({
      detector: 'cache_rebuilt_mid_session',
      key: row.requestId,
      scope: 'session',
      sessionId: row.sessionId,
      componentId: null,
      projectId: null,
      windowStart: row.occurredAt,
      windowEnd: row.occurredAt,
      occurrences: 1,
      estimatedTokens: row.cacheWriteTokens,
      evidence: {
        previousContextTokens: previous.contextTokens,
        cacheReadTokens: row.cacheReadTokens,
        cacheWriteTokens: row.cacheWriteTokens,
      },
    });
  }
  return findings;
}

export type SessionBaselineRow = {
  sessionId: string;
  baselineContextTokens: number;
  requests: number;
  startedAt: number;
  lastAt: number;
};

// A session whose first request already carried a large context, so every later request paid for it again.
export function heavyInitialContext(sessions: SessionBaselineRow[]): Finding[] {
  return sessions
    .filter(
      (session) =>
        session.baselineContextTokens >= THRESHOLDS.heavyInitialMinTokens &&
        session.requests >= 2,
    )
    .map((session) => ({
      detector: 'heavy_initial_context',
      key: session.sessionId,
      scope: 'session',
      sessionId: session.sessionId,
      componentId: null,
      projectId: null,
      windowStart: session.startedAt,
      windowEnd: session.lastAt,
      occurrences: 1,
      estimatedTokens: session.baselineContextTokens * (session.requests - 1),
      evidence: {
        baselineTokens: session.baselineContextTokens,
        requests: session.requests,
      },
    }));
}

export type ClassTotalRow = {
  projectId: number;
  queryClass: string;
  requests: number;
  tokens: number;
  firstAt: number;
  lastAt: number;
};

// Auxiliary requests (titles, suggestions, classifiers) that take a large share of a project's tokens.
export function heavyAuxiliaryRequests(rows: ClassTotalRow[]): Finding[] {
  const findings: Finding[] = [];
  for (const [projectId, classes] of groupBy(rows, (row) => row.projectId)) {
    const total = sum(classes.map((row) => row.tokens));
    const auxiliary = classes.filter((row) => row.queryClass === 'auxiliary');
    const auxiliaryRequests = sum(auxiliary.map((row) => row.requests));
    const auxiliaryTokens = sum(auxiliary.map((row) => row.tokens));
    if (total === 0 || auxiliaryRequests < THRESHOLDS.auxiliaryMinRequests) continue;
    const share = auxiliaryTokens / total;
    if (share < THRESHOLDS.auxiliaryMinShare) continue;
    findings.push({
      detector: 'heavy_auxiliary_requests',
      key: String(projectId),
      scope: 'project',
      sessionId: null,
      componentId: null,
      projectId,
      windowStart: Math.min(...auxiliary.map((row) => row.firstAt)),
      windowEnd: Math.max(...auxiliary.map((row) => row.lastAt)),
      occurrences: auxiliaryRequests,
      estimatedTokens: auxiliaryTokens,
      evidence: { sharePercent: Math.round(share * 100), totalTokens: total },
    });
  }
  return findings;
}

export type HookRow = {
  componentId: number;
  name: string;
  runs: number;
  injectedChars: number;
  extraTokens: number;
  firstAt: number;
  lastAt: number;
};

// A hook that injects a lot of text on every run.
export function verboseHookContext(hooks: HookRow[]): Finding[] {
  return hooks
    .filter(
      (hook) =>
        hook.runs >= THRESHOLDS.hookMinRuns &&
        hook.injectedChars / hook.runs >= THRESHOLDS.hookMinCharsPerRun,
    )
    .map((hook) => ({
      detector: 'verbose_hook_context',
      key: String(hook.componentId),
      scope: 'component',
      sessionId: null,
      componentId: hook.componentId,
      projectId: null,
      windowStart: hook.firstAt,
      windowEnd: hook.lastAt,
      occurrences: hook.runs,
      estimatedTokens: hook.extraTokens,
      evidence: {
        name: hook.name,
        averageChars: Math.round(hook.injectedChars / hook.runs),
      },
    }));
}

// Consecutive main-thread requests above the high-context line. Tokens above the line are the excess.
export function prolongedHighContext(requests: RequestRow[]): Finding[] {
  const findings: Finding[] = [];
  let run: RequestRow[] = [];
  const close = () => {
    if (run.length >= THRESHOLDS.highContextMinRequests) {
      const first = run[0]!;
      const last = run[run.length - 1]!;
      findings.push({
        detector: 'prolonged_high_context',
        key: first.requestId,
        scope: 'session',
        sessionId: first.sessionId,
        componentId: null,
        projectId: null,
        windowStart: first.occurredAt,
        windowEnd: last.occurredAt,
        occurrences: run.length,
        estimatedTokens: sum(run.map((row) => row.contextTokens - THRESHOLDS.highContextTokens)),
        evidence: {
          requests: run.length,
          peakContextTokens: Math.max(...run.map((row) => row.contextTokens)),
        },
      });
    }
    run = [];
  };
  for (const row of requests) {
    const sameThread = run.length > 0 && run[run.length - 1]!.threadId === row.threadId;
    if (!sameThread) close();
    if (row.contextTokens >= THRESHOLDS.highContextTokens) run.push(row);
    else close();
  }
  close();
  return findings;
}

export type FailureRow = {
  sessionId: string;
  promptId: string;
  toolComponentId: number;
  toolName: string;
  failures: number;
  failedResultChars: number;
  firstAt: number;
  lastAt: number;
};

// A tool that failed several times within one prompt. Each failure output went back into context.
export function repeatedToolFailure(rows: FailureRow[]): Finding[] {
  return rows
    .filter((row) => row.failures >= THRESHOLDS.failureMinCount)
    .map((row) => ({
      detector: 'repeated_tool_failure',
      key: `${row.promptId}:${row.toolComponentId}`,
      scope: 'session',
      sessionId: row.sessionId,
      componentId: row.toolComponentId,
      projectId: null,
      windowStart: row.firstAt,
      windowEnd: row.lastAt,
      occurrences: row.failures,
      estimatedTokens: tokensOf(row.failedResultChars),
      evidence: { tool: row.toolName, failures: row.failures, prompt: row.promptId },
    }));
}

// Loaders. Each reads one shape of the usage_ and report_ tables.

const listingRows = (db: Database) =>
  db
    .query<ListingRow, []>(
      `SELECT l.component_id AS componentId, c.kind AS kind, c.name AS name, t.session_id AS sessionId,
         l.listing_chars AS listingChars, l.listed_at AS listedAt,
         (SELECT COUNT(*) FROM usage_request r WHERE r.thread_id = l.thread_id) AS requests
       FROM usage_component_listing l
       JOIN usage_component c ON c.component_id = l.component_id
       JOIN usage_thread t ON t.thread_id = l.thread_id
       WHERE c.kind IN ('skill', 'agent')`,
    )
    .all();

const invocationCounts = (db: Database) =>
  new Map(
    db
      .query<{ componentId: number; n: number }, []>(
        'SELECT component_id AS componentId, COUNT(*) AS n FROM usage_component_invocation GROUP BY component_id',
      )
      .all()
      .map((row) => [row.componentId, row.n]),
  );

const toolResultRows = (db: Database) =>
  db
    .query<ToolResultRow, []>(
      `SELECT i.item_id AS itemId, t.session_id AS sessionId, COALESCE(tcc.name, 'unknown tool') AS toolName,
         i.attributed_tokens AS attributedTokens, i.requests_resident AS requests,
         first_r.occurred_at AS firstAt, last_r.occurred_at AS lastAt
       FROM usage_context_item i
       JOIN usage_thread t ON t.thread_id = i.thread_id
       JOIN usage_request first_r ON first_r.thread_id = i.thread_id AND first_r.thread_seq = i.first_thread_seq
       JOIN usage_request last_r ON last_r.thread_id = i.thread_id AND last_r.thread_seq = i.last_thread_seq
       LEFT JOIN usage_tool_call tc ON tc.tool_use_id = i.tool_use_id
       LEFT JOIN usage_component tcc ON tcc.component_id = tc.tool_component_id
       WHERE i.category = 'tool_result'`,
    )
    .all();

const fileAccessRows = (db: Database) =>
  db
    .query<FileAccessRow, []>(
      `SELECT tc.session_id AS sessionId, a.resource_id AS resourceId, res.locator AS locator,
         a.access AS access, tc.occurred_at AS occurredAt, COALESCE(tc.result_chars, 0) AS resultChars
       FROM usage_tool_call_resource a
       JOIN usage_tool_call tc ON tc.tool_use_id = a.tool_use_id
       JOIN usage_resource res ON res.resource_id = a.resource_id
       WHERE res.kind = 'file' AND a.access IN ('read', 'write')`,
    )
    .all();

const mainRequestRows = (db: Database) =>
  db
    .query<RequestRow, []>(
      `SELECT r.request_id AS requestId, r.session_id AS sessionId, r.thread_id AS threadId,
         r.cache_read_tokens AS cacheReadTokens, r.cache_write_tokens AS cacheWriteTokens,
         r.context_tokens AS contextTokens, r.occurred_at AS occurredAt
       FROM usage_request r
       WHERE r.query_class = 'main' AND r.thread_id IS NOT NULL
         AND r.cache_read_tokens IS NOT NULL AND r.cache_write_tokens IS NOT NULL
         AND r.context_tokens IS NOT NULL
       ORDER BY r.thread_id, r.thread_seq`,
    )
    .all();

const sessionBaselineRows = (db: Database) =>
  db
    .query<SessionBaselineRow, []>(
      `SELECT rs.session_id AS sessionId, rs.baseline_context_tokens AS baselineContextTokens,
         rs.requests AS requests, s.started_at AS startedAt, s.last_activity_at AS lastAt
       FROM report_session rs
       JOIN usage_session s ON s.session_id = rs.session_id
       WHERE rs.baseline_context_tokens IS NOT NULL`,
    )
    .all();

const classTotalRows = (db: Database) =>
  db
    .query<ClassTotalRow, []>(
      `SELECT s.project_id AS projectId, r.query_class AS queryClass, COUNT(*) AS requests,
         SUM(COALESCE(r.input_tokens, 0) + COALESCE(r.output_tokens, 0)
           + COALESCE(r.cache_read_tokens, 0) + COALESCE(r.cache_write_tokens, 0)) AS tokens,
         MIN(r.occurred_at) AS firstAt, MAX(r.occurred_at) AS lastAt
       FROM usage_request r
       JOIN usage_session s ON s.session_id = r.session_id
       WHERE s.project_id IS NOT NULL
       GROUP BY s.project_id, r.query_class`,
    )
    .all();

// Each hook_context item is one injection. Its extra tokens are the requests after the first one that carried it.
const hookRows = (db: Database) =>
  db
    .query<HookRow, []>(
      `SELECT i.component_id AS componentId, c.name AS name, COUNT(*) AS runs,
         SUM(COALESCE(i.chars, 0)) AS injectedChars,
         SUM(i.carried_tokens - i.attributed_tokens) AS extraTokens,
         MIN(first_r.occurred_at) AS firstAt, MAX(first_r.occurred_at) AS lastAt
       FROM usage_context_item i
       JOIN usage_component c ON c.component_id = i.component_id
       JOIN usage_request first_r ON first_r.thread_id = i.thread_id AND first_r.thread_seq = i.first_thread_seq
       WHERE i.category = 'hook_context'
       GROUP BY i.component_id`,
    )
    .all();

const failureRows = (db: Database) =>
  db
    .query<FailureRow, []>(
      `SELECT tc.session_id AS sessionId, tc.prompt_id AS promptId, tc.tool_component_id AS toolComponentId,
         c.name AS toolName, COUNT(*) AS failures,
         SUM(COALESCE(tc.result_chars, 0)) AS failedResultChars,
         MIN(tc.occurred_at) AS firstAt, MAX(tc.occurred_at) AS lastAt
       FROM usage_tool_call tc
       JOIN usage_component c ON c.component_id = tc.tool_component_id
       WHERE tc.outcome = 'failure' AND tc.prompt_id IS NOT NULL
       GROUP BY tc.session_id, tc.prompt_id, tc.tool_component_id`,
    )
    .all();

// Recomputes every finding from the current usage_ and report_ rows. Must run inside the caller's transaction.
export function rebuildFindings(db: Database, now: number): void {
  const requests = mainRequestRows(db);
  const findings: Finding[] = [
    ...listedNeverInvoked(listingRows(db), invocationCounts(db)),
    ...largeToolResultKept(toolResultRows(db)),
    ...fileRereadUnchanged(fileAccessRows(db)),
    ...cacheRebuiltMidSession(requests),
    ...heavyInitialContext(sessionBaselineRows(db)),
    ...heavyAuxiliaryRequests(classTotalRows(db)),
    ...verboseHookContext(hookRows(db)),
    ...prolongedHighContext(requests),
    ...repeatedToolFailure(failureRows(db)),
  ];

  db.exec('DELETE FROM report_finding');
  const insert = db.query(
    `INSERT INTO report_finding (finding_id, detector, detector_version, scope, session_id, component_id,
       project_id, window_start, window_end, occurrences, estimated_tokens, evidence, computed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const finding of findings) {
    insert.run(
      `${finding.detector}:${finding.key}`,
      finding.detector,
      DETECTOR_VERSION,
      finding.scope,
      finding.sessionId,
      finding.componentId,
      finding.projectId,
      finding.windowStart,
      finding.windowEnd,
      finding.occurrences,
      finding.estimatedTokens,
      JSON.stringify(finding.evidence),
      now,
    );
  }
}
