import type { Database } from 'bun:sqlite';
import { rebuildFindings } from './findings.ts';

// Summaries for the Explorer. Rebuilt in full from usage_, so any row can be deleted without loss.

export const ACTIVITY_KINDS = [
  'plan',
  'implement',
  'debug',
  'review',
  'explore',
  'research',
  'docs',
  'operate',
  'chat',
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

const docExtensions = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc']);

export type PromptFacts = {
  tools: { name: string; outcome: string }[];
  edits: { extension: string | null }[];
  invokes: { kind: string; name: string }[];
};

// Heuristic from the tools a prompt used. Order matters: the first rule that matches wins.
export function activityKindOf(facts: PromptFacts): ActivityKind {
  const names = new Set(facts.tools.map((tool) => tool.name));
  if (names.size === 0) return 'chat';
  if (
    names.has('EnterPlanMode') ||
    names.has('ExitPlanMode') ||
    facts.invokes.some((invoke) => /plan/i.test(invoke.name))
  )
    return 'plan';
  if (facts.invokes.some((invoke) => /review/i.test(invoke.name)))
    return 'review';
  if (facts.edits.length > 0) {
    if (
      facts.tools.some(
        (tool) => tool.name === 'Bash' && tool.outcome === 'failure',
      )
    )
      return 'debug';
    return facts.edits.every(
      (edit) => edit.extension !== null && docExtensions.has(edit.extension),
    )
      ? 'docs'
      : 'implement';
  }
  if (names.has('WebSearch') || names.has('WebFetch')) return 'research';
  if (names.has('Bash')) return 'operate';
  return 'explore';
}

const dayOf = (ms: number): string => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const mostCommon = <T extends string>(values: T[]): T | null => {
  const counts = new Map<T, number>();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  let best: T | null = null;
  let bestCount = 0;
  for (const [value, count] of counts)
    if (count > bestCount) {
      best = value;
      bestCount = count;
    }
  return best;
};

type PromptRow = {
  prompt_id: string;
  session_id: string;
  project_id: number | null;
  started_at: number;
};

function reportPrompts(db: Database): Map<string, ActivityKind> {
  const prompts = db
    .query<PromptRow, []>(
      `SELECT p.prompt_id, p.session_id, s.project_id, p.started_at
       FROM usage_prompt p JOIN usage_session s USING (session_id)`,
    )
    .all();

  const tools = new Map<string, { name: string; outcome: string }[]>();
  for (const row of db
    .query<{ prompt_id: string; name: string; outcome: string }, []>(
      `SELECT tc.prompt_id, c.name, tc.outcome FROM usage_tool_call tc
       JOIN usage_component c ON c.component_id = tc.tool_component_id
       WHERE tc.prompt_id IS NOT NULL`,
    )
    .all())
    tools.set(row.prompt_id, [...(tools.get(row.prompt_id) ?? []), row]);

  const edits = new Map<string, { extension: string | null }[]>();
  const extensions = new Map<string, { extension: string | null }[]>();
  for (const row of db
    .query<{ prompt_id: string; extension: string | null; access: string }, []>(
      `SELECT tc.prompt_id, r.extension, x.access FROM usage_tool_call_resource x
       JOIN usage_tool_call tc USING (tool_use_id)
       JOIN usage_resource r USING (resource_id)
       WHERE tc.prompt_id IS NOT NULL`,
    )
    .all()) {
    const item = { extension: row.extension };
    extensions.set(row.prompt_id, [
      ...(extensions.get(row.prompt_id) ?? []),
      item,
    ]);
    if (row.access === 'write')
      edits.set(row.prompt_id, [...(edits.get(row.prompt_id) ?? []), item]);
  }

  const invokes = new Map<string, { kind: string; name: string }[]>();
  for (const row of db
    .query<{ prompt_id: string; kind: string; name: string }, []>(
      `SELECT i.prompt_id, c.kind, c.name FROM usage_component_invocation i
       JOIN usage_component c ON c.component_id = i.component_id
       WHERE i.prompt_id IS NOT NULL`,
    )
    .all())
    invokes.set(row.prompt_id, [...(invokes.get(row.prompt_id) ?? []), row]);

  const kinds = new Map<string, ActivityKind>();
  for (const prompt of prompts) {
    const facts: PromptFacts = {
      tools: tools.get(prompt.prompt_id) ?? [],
      edits: edits.get(prompt.prompt_id) ?? [],
      invokes: invokes.get(prompt.prompt_id) ?? [],
    };
    kinds.set(prompt.prompt_id, activityKindOf(facts));
  }

  insertPromptRows(db, prompts, kinds, extensions);
  return kinds;
}

function insertPromptRows(
  db: Database,
  prompts: PromptRow[],
  kinds: Map<string, ActivityKind>,
  extensions: Map<string, { extension: string | null }[]>,
) {
  const aggregates = new Map<
    string,
    {
      requests: number;
      input: number;
      output: number;
      read: number;
      write: number;
      subagent: number;
      auxiliary: number;
      first: number;
      last: number;
    }
  >();
  for (const row of db
    .query<
      {
        prompt_id: string;
        query_class: string;
        input: number;
        output: number;
        read: number;
        write: number;
        occurred_at: number;
      },
      []
    >(
      `SELECT prompt_id, query_class,
         coalesce(input_tokens, 0) AS input, coalesce(output_tokens, 0) AS output,
         coalesce(cache_read_tokens, 0) AS read, coalesce(cache_write_tokens, 0) AS write,
         occurred_at
       FROM usage_request WHERE prompt_id IS NOT NULL`,
    )
    .all()) {
    const total = row.input + row.output + row.read + row.write;
    const current = aggregates.get(row.prompt_id) ?? {
      requests: 0,
      input: 0,
      output: 0,
      read: 0,
      write: 0,
      subagent: 0,
      auxiliary: 0,
      first: row.occurred_at,
      last: row.occurred_at,
    };
    current.requests += 1;
    current.input += row.input;
    current.output += row.output;
    current.read += row.read;
    current.write += row.write;
    if (row.query_class === 'subagent') current.subagent += total;
    if (row.query_class === 'auxiliary') current.auxiliary += total;
    current.first = Math.min(current.first, row.occurred_at);
    current.last = Math.max(current.last, row.occurred_at);
    aggregates.set(row.prompt_id, current);
  }

  const context = new Map<
    string,
    { start: number | null; end: number | null }
  >();
  for (const row of db
    .query<{ prompt_id: string; context: number | null }, []>(
      `SELECT prompt_id, context_tokens AS context FROM usage_request
       WHERE prompt_id IS NOT NULL AND query_class = 'main' ORDER BY occurred_at, thread_seq`,
    )
    .all()) {
    const current = context.get(row.prompt_id) ?? { start: null, end: null };
    current.start ??= row.context;
    current.end = row.context;
    context.set(row.prompt_id, current);
  }

  const toolStats = new Map<
    string,
    { calls: number; failures: number; chars: number }
  >();
  for (const row of db
    .query<
      { prompt_id: string; calls: number; failures: number; chars: number },
      []
    >(
      `SELECT prompt_id, count(*) AS calls, sum(outcome = 'failure') AS failures,
         coalesce(sum(result_chars), 0) AS chars
       FROM usage_tool_call WHERE prompt_id IS NOT NULL GROUP BY prompt_id`,
    )
    .all())
    toolStats.set(row.prompt_id, row);

  const invocationCounts = new Map<
    string,
    { skills: number; agents: number }
  >();
  for (const row of db
    .query<{ prompt_id: string; kind: string; n: number }, []>(
      `SELECT i.prompt_id, c.kind, count(*) AS n FROM usage_component_invocation i
       JOIN usage_component c USING (component_id)
       WHERE i.prompt_id IS NOT NULL GROUP BY i.prompt_id, c.kind`,
    )
    .all()) {
    const current = invocationCounts.get(row.prompt_id) ?? {
      skills: 0,
      agents: 0,
    };
    if (row.kind === 'skill') current.skills += row.n;
    if (row.kind === 'agent') current.agents += row.n;
    invocationCounts.set(row.prompt_id, current);
  }

  const compactions = new Map<string, number>();
  for (const row of db
    .query<
      { prompt_id: string; n: number },
      []
    >('SELECT prompt_id, count(*) AS n FROM usage_compaction WHERE prompt_id IS NOT NULL GROUP BY prompt_id')
    .all())
    compactions.set(row.prompt_id, row.n);

  const insert = db.query(
    `INSERT INTO report_prompt (prompt_id, session_id, project_id, day, activity_kind, main_extension,
       requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, subagent_tokens,
       auxiliary_tokens, context_start_tokens, context_end_tokens, tool_calls, tool_failures,
       tool_result_chars, skills_invoked, agents_spawned, compactions, duration_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const prompt of prompts) {
    const agg = aggregates.get(prompt.prompt_id);
    const ctx = context.get(prompt.prompt_id);
    const tools = toolStats.get(prompt.prompt_id);
    const invokes = invocationCounts.get(prompt.prompt_id);
    insert.run(
      prompt.prompt_id,
      prompt.session_id,
      prompt.project_id,
      dayOf(prompt.started_at),
      kinds.get(prompt.prompt_id) ?? 'chat',
      mostCommon(
        (extensions.get(prompt.prompt_id) ?? []).flatMap((item) =>
          item.extension ? [item.extension] : [],
        ),
      ),
      agg?.requests ?? 0,
      agg?.input ?? 0,
      agg?.output ?? 0,
      agg?.read ?? 0,
      agg?.write ?? 0,
      agg?.subagent ?? 0,
      agg?.auxiliary ?? 0,
      ctx?.start ?? null,
      ctx?.end ?? null,
      tools?.calls ?? 0,
      tools?.failures ?? 0,
      tools?.chars ?? 0,
      invokes?.skills ?? 0,
      invokes?.agents ?? 0,
      compactions.get(prompt.prompt_id) ?? 0,
      agg ? agg.last - agg.first : null,
    );
  }
}

function reportSessions(db: Database, kinds: Map<string, ActivityKind>) {
  const sessions = db
    .query<
      { session_id: string; project_id: number | null; started_at: number },
      []
    >('SELECT session_id, project_id, started_at FROM usage_session')
    .all();

  const promptKinds = new Map<string, ActivityKind[]>();
  const promptDuration = new Map<string, number>();
  for (const row of db
    .query<
      { session_id: string; prompt_id: string; duration: number | null },
      []
    >('SELECT session_id, prompt_id, duration_ms AS duration FROM report_prompt')
    .all()) {
    promptKinds.set(row.session_id, [
      ...(promptKinds.get(row.session_id) ?? []),
      kinds.get(row.prompt_id) ?? 'chat',
    ]);
    promptDuration.set(
      row.session_id,
      (promptDuration.get(row.session_id) ?? 0) + (row.duration ?? 0),
    );
  }

  const totals = new Map<
    string,
    {
      prompts: number;
      requests: number;
      input: number;
      output: number;
      read: number;
      write: number;
      baseline: number | null;
      peak: number | null;
      incomplete: number;
    }
  >();
  for (const row of db
    .query<
      {
        session_id: string;
        input: number;
        output: number;
        read: number;
        write: number;
        context: number | null;
        sources: number;
        occurred_at: number;
        query_class: string;
        thread_seq: number | null;
      },
      []
    >(
      `SELECT session_id, coalesce(input_tokens, 0) AS input, coalesce(output_tokens, 0) AS output,
         coalesce(cache_read_tokens, 0) AS read, coalesce(cache_write_tokens, 0) AS write,
         context_tokens AS context, from_otel + from_transcript AS sources, occurred_at,
         query_class, thread_seq
       FROM usage_request ORDER BY occurred_at`,
    )
    .all()) {
    const current = totals.get(row.session_id) ?? {
      prompts: 0,
      requests: 0,
      input: 0,
      output: 0,
      read: 0,
      write: 0,
      baseline: null,
      peak: null,
      incomplete: 0,
    };
    current.requests += 1;
    current.input += row.input;
    current.output += row.output;
    current.read += row.read;
    current.write += row.write;
    if (row.sources < 2) current.incomplete += 1;
    if (row.context !== null) {
      current.peak = Math.max(current.peak ?? 0, row.context);
      if (row.query_class === 'main' && current.baseline === null)
        current.baseline = row.context;
    }
    totals.set(row.session_id, current);
  }

  const compactions = new Map<string, number>();
  for (const row of db
    .query<{ session_id: string; n: number }, []>(
      `SELECT t.session_id, count(*) AS n FROM usage_compaction c
       JOIN usage_thread t ON t.thread_id = c.thread_id GROUP BY t.session_id`,
    )
    .all())
    compactions.set(row.session_id, row.n);

  const insert = db.query(
    `INSERT INTO report_session (session_id, project_id, day, main_activity_kind, prompts, requests,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, baseline_context_tokens,
       peak_context_tokens, compactions, incomplete_requests, active_ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const session of sessions) {
    const total = totals.get(session.session_id);
    const kindsOfSession = promptKinds.get(session.session_id) ?? [];
    insert.run(
      session.session_id,
      session.project_id,
      dayOf(session.started_at),
      mostCommon(kindsOfSession),
      kindsOfSession.length,
      total?.requests ?? 0,
      total?.input ?? 0,
      total?.output ?? 0,
      total?.read ?? 0,
      total?.write ?? 0,
      total?.baseline ?? null,
      total?.peak ?? null,
      compactions.get(session.session_id) ?? 0,
      total?.incomplete ?? 0,
      promptDuration.get(session.session_id) ?? null,
    );
  }
}

function reportUsageDaily(db: Database) {
  type Bucket = {
    requests: number;
    input: number;
    output: number;
    read: number;
    write: number;
    incomplete: number;
  };
  const buckets = new Map<string, Bucket & { key: string[] }>();
  for (const row of db
    .query<
      {
        occurred_at: number;
        project_id: number | null;
        model: string | null;
        effort: string | null;
        query_class: string;
        query_source: string | null;
        input: number;
        output: number;
        read: number;
        write: number;
        sources: number;
      },
      []
    >(
      `SELECT r.occurred_at, s.project_id, r.model, r.effort, r.query_class, r.query_source,
         coalesce(r.input_tokens, 0) AS input, coalesce(r.output_tokens, 0) AS output,
         coalesce(r.cache_read_tokens, 0) AS read, coalesce(r.cache_write_tokens, 0) AS write,
         r.from_otel + r.from_transcript AS sources
       FROM usage_request r JOIN usage_session s USING (session_id)`,
    )
    .all()) {
    const day = dayOf(row.occurred_at);
    const project = row.project_id ?? 0;
    const model = row.model ?? 'unknown';
    const effort = row.effort ?? 'unknown';
    const source = row.query_source ?? 'unknown';
    const id = [
      day,
      String(project),
      model,
      effort,
      row.query_class,
      source,
    ].join('\u0000');
    const bucket = buckets.get(id) ?? {
      key: [day, String(project), model, effort, row.query_class, source],
      requests: 0,
      input: 0,
      output: 0,
      read: 0,
      write: 0,
      incomplete: 0,
    };
    bucket.requests += 1;
    bucket.input += row.input;
    bucket.output += row.output;
    bucket.read += row.read;
    bucket.write += row.write;
    if (row.sources < 2) bucket.incomplete += 1;
    buckets.set(id, bucket);
  }

  const insert = db.query(
    `INSERT INTO report_usage_daily (day, project_id, model, effort, query_class, query_source, requests,
       input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, incomplete_requests)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const bucket of buckets.values())
    insert.run(
      ...bucket.key,
      bucket.requests,
      bucket.input,
      bucket.output,
      bucket.read,
      bucket.write,
      bucket.incomplete,
    );
}

function reportComponentsAndContext(db: Database) {
  // Per session and component: was it listed, loaded into context, invoked, and how many tokens did it occupy.
  type Entry = {
    listed: boolean;
    loaded: boolean;
    invoked: boolean;
    byUser: number;
    byModel: number;
    context: number;
    carried: number;
  };
  const sessions = db
    .query<
      {
        session_id: string;
        project_id: number | null;
        started_at: number;
        kind: string | null;
      },
      []
    >(
      `SELECT s.session_id, s.project_id, s.started_at, r.main_activity_kind AS kind
       FROM usage_session s LEFT JOIN report_session r USING (session_id)`,
    )
    .all();

  const perSession = new Map<string, Map<number, Entry>>();
  const entryOf = (sessionId: string, componentId: number): Entry => {
    const byComponent = perSession.get(sessionId) ?? new Map<number, Entry>();
    perSession.set(sessionId, byComponent);
    const entry = byComponent.get(componentId) ?? {
      listed: false,
      loaded: false,
      invoked: false,
      byUser: 0,
      byModel: 0,
      context: 0,
      carried: 0,
    };
    byComponent.set(componentId, entry);
    return entry;
  };

  for (const row of db
    .query<{ session_id: string; component_id: number }, []>(
      `SELECT DISTINCT t.session_id, l.component_id FROM usage_component_listing l
       JOIN usage_thread t USING (thread_id)`,
    )
    .all())
    entryOf(row.session_id, row.component_id).listed = true;

  for (const row of db
    .query<
      {
        session_id: string;
        component_id: number;
        attributed: number;
        carried: number;
      },
      []
    >(
      `SELECT t.session_id, ci.component_id, sum(ci.attributed_tokens) AS attributed,
         sum(ci.carried_tokens) AS carried
       FROM usage_context_item ci JOIN usage_thread t USING (thread_id)
       WHERE ci.component_id IS NOT NULL GROUP BY t.session_id, ci.component_id`,
    )
    .all()) {
    const entry = entryOf(row.session_id, row.component_id);
    entry.loaded = true;
    entry.context += row.attributed;
    entry.carried += row.carried;
  }

  for (const row of db
    .query<
      {
        session_id: string;
        component_id: number;
        invoked_by: string;
        n: number;
      },
      []
    >(
      `SELECT session_id, component_id, invoked_by, count(*) AS n
       FROM usage_component_invocation GROUP BY session_id, component_id, invoked_by`,
    )
    .all()) {
    const entry = entryOf(row.session_id, row.component_id);
    entry.invoked = true;
    if (row.invoked_by === 'user') entry.byUser += row.n;
    if (row.invoked_by === 'model') entry.byModel += row.n;
  }

  type Daily = Entry & { key: [string, number, string, number] };
  const daily = new Map<string, Daily>();
  for (const session of sessions) {
    const kind = session.kind ?? 'chat';
    const day = dayOf(session.started_at);
    const project = session.project_id ?? 0;
    for (const [componentId, entry] of perSession.get(session.session_id) ??
      []) {
      const id = [day, project, kind, componentId].join('\u0000');
      const current = daily.get(id) ?? {
        key: [day, project, kind, componentId],
        listed: false,
        loaded: false,
        invoked: false,
        byUser: 0,
        byModel: 0,
        context: 0,
        carried: 0,
      };
      current.listed ||= entry.listed;
      current.loaded ||= entry.loaded;
      current.invoked ||= entry.invoked;
      current.byUser += entry.byUser;
      current.byModel += entry.byModel;
      current.context += entry.context;
      current.carried += entry.carried;
      daily.set(id, current);
    }
  }

  const insertComponent = db.query(
    `INSERT INTO report_component_daily (day, project_id, activity_kind, component_id, sessions_listed,
       sessions_loaded, sessions_invoked, invocations_by_user, invocations_by_model, context_tokens, carried_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of daily.values())
    insertComponent.run(
      ...row.key,
      row.listed ? 1 : 0,
      row.loaded ? 1 : 0,
      row.invoked ? 1 : 0,
      row.byUser,
      row.byModel,
      row.context,
      row.carried,
    );

  type ContextRow = {
    occurred_at: number | null;
    project_id: number | null;
    thread_kind: string;
    category: string;
    attributed: number;
    carried: number;
  };
  const contextRows = db
    .query<ContextRow, []>(
      `SELECT r.occurred_at, s.project_id, t.kind AS thread_kind, ci.category,
         ci.attributed_tokens AS attributed, ci.carried_tokens AS carried
       FROM usage_context_item ci
       JOIN usage_thread t USING (thread_id)
       JOIN usage_session s ON s.session_id = t.session_id
       LEFT JOIN usage_request r ON r.thread_id = ci.thread_id AND r.thread_seq = ci.first_thread_seq`,
    )
    .all();

  const context = new Map<
    string,
    {
      key: [string, number, string, string];
      items: number;
      attributed: number;
      carried: number;
    }
  >();
  for (const row of contextRows) {
    const day = dayOf(row.occurred_at ?? 0);
    const project = row.project_id ?? 0;
    const id = [day, project, row.thread_kind, row.category].join('\u0000');
    const current = context.get(id) ?? {
      key: [day, project, row.thread_kind, row.category],
      items: 0,
      attributed: 0,
      carried: 0,
    };
    current.items += 1;
    current.attributed += row.attributed;
    current.carried += row.carried;
    context.set(id, current);
  }

  const insertContext = db.query(
    `INSERT INTO report_context_daily (day, project_id, thread_kind, category, items, attributed_tokens, carried_tokens)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  for (const row of context.values())
    insertContext.run(...row.key, row.items, row.attributed, row.carried);
}

// Rebuilds every report_ table and report_finding in one transaction.
export function rebuildReports(db: Database): void {
  db.transaction(() => {
    for (const table of [
      'report_context_daily',
      'report_component_daily',
      'report_usage_daily',
      'report_session',
      'report_prompt',
    ])
      db.exec(`DELETE FROM ${table}`);
    const kinds = reportPrompts(db);
    reportSessions(db, kinds);
    reportUsageDaily(db);
    reportComponentsAndContext(db);
    rebuildFindings(db, Date.now());
  }).immediate();
}
