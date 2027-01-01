import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceStore } from '@hstack/storage/bun';
import { SqliteUsageRepository } from '@hstack/storage/node';

// Offsets in ms from base, so every row falls inside the 7-day query window.
const base = Date.now() - 3_600_000;
const dayKey = (ms: number) => {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

// Inserts one row. Column names come from the fixture, not from user input.
function insert(
  db: { query: (sql: string) => { run: (...values: unknown[]) => unknown } },
  table: string,
  row: Record<string, unknown>,
) {
  const columns = Object.keys(row);
  db.query(
    `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
  ).run(...Object.values(row));
}

// Builds telemetry.sqlite with the real schema, then fills the usage_ and report_ tables for one session.
function fixture(): { directory: string; repository: SqliteUsageRepository } {
  const directory = mkdtempSync(join(tmpdir(), 'session-repo-'));
  const store = new SourceStore(directory);
  const db = store.db;
  const rows = (table: string, list: Record<string, unknown>[]) =>
    list.forEach((row) => insert(db, table, row));

  rows('usage_project', [{ project_id: 1, root_path: '/p/x', name: 'proj-x' }]);
  rows('usage_session', [
    {
      session_id: 's1',
      project_id: 1,
      title: 'Exibir título da sessão',
      started_at: base,
      last_activity_at: base + 9000,
      has_otel: 1,
      has_transcript: 1,
      transform_version: 1,
    },
  ]);
  rows('usage_component', [
    { component_id: 1, kind: 'skill', name: 'review', first_seen_at: base, last_seen_at: base },
    { component_id: 2, kind: 'tool', name: 'Bash', first_seen_at: base, last_seen_at: base },
    { component_id: 3, kind: 'rule', name: '/rules/a.md', first_seen_at: base, last_seen_at: base },
    { component_id: 4, kind: 'agent', name: 'Explore', first_seen_at: base, last_seen_at: base },
    { component_id: 5, kind: 'hook', name: 'PreToolUse', first_seen_at: base, last_seen_at: base },
  ]);
  rows('usage_thread', [
    { thread_id: 'th-main', session_id: 's1', kind: 'main', spawn_depth: 0, started_at: base },
    {
      thread_id: 'th-agent',
      session_id: 's1',
      kind: 'subagent',
      parent_thread_id: 'th-main',
      agent_component_id: 4,
      spawn_depth: 1,
      started_at: base + 2000,
      ended_at: base + 6000,
    },
  ]);
  rows('usage_prompt', [
    { prompt_id: 'p1', session_id: 's1', prompt_seq: 1, started_at: base + 2000, ended_at: base + 3000 },
    { prompt_id: 'p2', session_id: 's1', prompt_seq: 2, started_at: base + 9000, ended_at: base + 9000 },
  ]);
  rows('usage_request', [
    {
      request_id: 'r1', session_id: 's1', thread_id: 'th-main', prompt_id: 'p1', thread_seq: 1,
      model: 'model-a', effort: 'high', query_class: 'main',
      input_tokens: 100, output_tokens: 20, cache_read_tokens: 40, cache_write_tokens: 0,
      occurred_at: base + 2000, from_otel: 1, from_transcript: 0,
    },
    {
      request_id: 'r2', session_id: 's1', thread_id: 'th-main', prompt_id: 'p1', thread_seq: 2,
      model: 'model-a', effort: 'high', query_class: 'main',
      input_tokens: 50, output_tokens: 5, cache_read_tokens: 0, cache_write_tokens: 0,
      occurred_at: base + 3000, from_otel: 1, from_transcript: 0,
    },
    {
      request_id: 'r3', session_id: 's1', thread_id: 'th-main', prompt_id: 'p2', thread_seq: 3,
      model: 'model-b', effort: 'low', query_class: 'main',
      input_tokens: 10, output_tokens: 1, cache_read_tokens: 0, cache_write_tokens: 0,
      occurred_at: base + 9000, from_otel: 1, from_transcript: 0,
    },
  ]);
  rows('usage_tool_call', [
    {
      tool_use_id: 'tu1', session_id: 's1', thread_id: 'th-main', prompt_id: 'p1', request_id: 'r2',
      tool_component_id: 2, outcome: 'success', duration_ms: 500, occurred_at: base + 2500,
    },
  ]);
  rows('usage_component_invocation', [
    {
      invocation_id: 'inv1', session_id: 's1', thread_id: 'th-main', prompt_id: 'p1',
      component_id: 1, invoked_by: 'user', occurred_at: base + 2100,
    },
  ]);
  rows('usage_context_item', [
    {
      thread_id: 'th-main', prompt_id: 'p1', category: 'rule', component_id: 3,
      chars: 100, attributed_tokens: 30, first_thread_seq: 1, last_thread_seq: 3,
    },
  ]);
  rows('usage_context_item', [
    {
      thread_id: 'th-main', prompt_id: 'p1', category: 'skill_body', component_id: 1,
      chars: 80, attributed_tokens: 20, first_thread_seq: 2, last_thread_seq: 3,
    },
  ]);
  rows('usage_hook_run', [
    {
      hook_run_id: 'h-blocked', session_id: 's1', prompt_id: 'p1', component_id: 5,
      hook_event: 'PreToolUse', blocking_count: 1, error_count: 0, occurred_at: base + 2600,
    },
    {
      hook_run_id: 'h-passed', session_id: 's1', prompt_id: 'p1', component_id: 5,
      hook_event: 'PostToolUse', blocking_count: 0, error_count: 0, occurred_at: base + 2700,
    },
  ]);
  rows('usage_api_error', [
    {
      error_id: 'e1', session_id: 's1', prompt_id: 'p1', status_code: '429',
      retries_exhausted: 1, occurred_at: base + 4000,
    },
  ]);
  rows('usage_metric_point', [
    { point_id: 'm1', metric: 'claude_code.token.usage', dimension: 'input', start_at: base, end_at: base + 1000, value: 100 },
    { point_id: 'm2', metric: 'claude_code.token.usage', dimension: 'output', start_at: base, end_at: base + 1000, value: 20 },
  ]);
  rows('report_component_daily', [
    {
      day: dayKey(base), project_id: 1, activity_kind: 'implement', component_id: 2,
      sessions_listed: 1, sessions_loaded: 1, sessions_invoked: 1,
      invocations_by_user: 0, invocations_by_model: 3, context_tokens: 0, carried_tokens: 500,
    },
  ]);
  store.close();
  return { directory, repository: new SqliteUsageRepository(directory) };
}

test('session detail totals, prompts, and the time span of its activity', () => {
  const { directory, repository } = fixture();
  try {
    const session = repository.readSession('s1');

    expect(session).toMatchObject({
      sessionId: 's1',
      projectId: '1',
      title: 'Exibir título da sessão',
      totals: { requests: 3, input: 160, output: 26 },
      startedAt: base + 2000,
      endedAt: base + 9000,
    });
    expect(session!.prompts).toEqual([
      { id: 'p1', startedAt: base + 2000, endedAt: base + 3000, requests: 2, input: 150, output: 25 },
      { id: 'p2', startedAt: base + 9000, endedAt: base + 9000, requests: 1, input: 10, output: 1 },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('activities come from tools, skills, rules, agents, blocked hooks and API errors, in end order', () => {
  const { directory, repository } = fixture();
  try {
    const activities = repository.readSession('s1')!.activities;

    expect(activities.map((item) => [item.kind, item.name, item.promptId])).toEqual([
      ['rule', '/rules/a.md', 'p1'],
      ['skill', 'review', 'p1'],
      ['tool', 'Bash', 'p1'],
      ['hook', 'PreToolUse', 'p1'],
      ['error', '429', 'p1'],
      ['agent', 'Explore', null],
    ]);
    const tool = activities.find((item) => item.kind === 'tool')!;
    expect([tool.startedAt, tool.endedAt, tool.durationMs, tool.status]).toEqual([
      base + 2000, base + 2500, 500, 'success',
    ]);
    const agent = activities.find((item) => item.kind === 'agent')!;
    expect([agent.startedAt, agent.endedAt, agent.durationMs]).toEqual([
      base + 2000, base + 6000, 4000,
    ]);
    expect(activities.find((item) => item.kind === 'hook')!.status).toBe('blocked');
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an unknown session has no detail', () => {
  const { directory, repository } = fixture();
  try {
    expect(repository.readSession('missing')).toBeNull();
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('the list carries the session title, totals with cache, and the last request time', () => {
  const { directory, repository } = fixture();
  try {
    const usage = repository.read({ days: 7, project: null, session: null });

    expect(usage.sessions).toHaveLength(1);
    expect(usage.sessions[0]).toMatchObject({
      session_id: 's1',
      project_id: '1',
      title: 'Exibir título da sessão',
      requests: 3,
      total: 226,
      last_recorded_at: base + 9000,
    });
    expect(usage.totals).toMatchObject({ requests: 3, cache_read: 40, total: 226, incomplete: 0 });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('skill rows count invocations and the context their bodies carried, and rules count context loads', () => {
  const { directory, repository } = fixture();
  try {
    const usage = repository.read({ days: 7, project: null, session: null });

    expect(usage.skills).toEqual([
      expect.objectContaining({
        skill_name: 'review',
        invocations: 1,
        by_user: 1,
        sessions: 1,
        carried_tokens: 40,
      }),
    ]);
    expect(usage.rules).toEqual([{ rule: '/rules/a.md', loads: 1 }]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('project and session filters narrow requests, and components follow the project filter only', () => {
  const { directory, repository } = fixture();
  try {
    const other = repository.read({ days: 7, project: '2', session: null });
    expect(other.sessions).toEqual([]);
    expect(other.components).toEqual([]);

    const mine = repository.read({ days: 7, project: '1', session: 's1' });
    expect(mine.timeline).toHaveLength(3);
    expect(mine.components).toEqual([
      { kind: 'tool', component: 'Bash', invocations: 3, carried_tokens: 500 },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('native token totals and collector times come from metric points and session rows', () => {
  const { directory, repository } = fixture();
  try {
    const usage = repository.read({ days: 7, project: null, session: null });

    expect(usage.metricTokens).toEqual(
      expect.arrayContaining([
        { dimension: 'input', total: 100, points: 1 },
        { dimension: 'output', total: 20, points: 1 },
      ]),
    );
    expect(usage.collector).toEqual({
      requestsLastAt: base + 9000,
      metricsLastAt: base + 1000,
      transcriptLastAt: base + 9000,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('a directory without telemetry gives an empty usage, not an error', () => {
  const directory = mkdtempSync(join(tmpdir(), 'session-repo-empty-'));
  try {
    const usage = new SqliteUsageRepository(directory).read({ days: 7, project: null, session: null });
    expect(usage.totals).toBeNull();
    expect(usage.sessions).toEqual([]);
    expect(usage.collector).toEqual({ requestsLastAt: null, metricsLastAt: null, transcriptLastAt: null });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
