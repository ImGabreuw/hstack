import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '@hstack/storage/bun';
import { SqliteUsageRepository } from '@hstack/storage/node';

// Offsets in ms from the fixture's base time, so the rows fall inside the usage query window.
const base = Date.now() - 3_600_000;

// Builds a real state database through the hook store (titles) and the telemetry schema (events, requests).
function fixture(): { directory: string; repository: SqliteUsageRepository } {
  const directory = mkdtempSync(join(tmpdir(), 'session-repo-'));
  const store = new Store(directory);
  store.title('s1', 'Exibir título da sessão');
  const db = store.db;
  db.query("INSERT INTO telemetry_sessions VALUES ('s1','proj-x',?)").run(base);
  const request = db.query(
    `INSERT INTO model_requests (id, session_id, turn_id, input_tokens, output_tokens, recorded_at)
     VALUES (?,?,?,?,?,?)`,
  );
  request.run('r1', 's1', 't1', 100, 20, base + 2000);
  request.run('r2', 's1', 't1', 50, 5, base + 3000);
  request.run('r3', 's1', 't2', 10, 1, base + 9000);
  const event = db.query(
    `INSERT INTO telemetry_events (id, session_id, turn_id, kind, component, status, detail, duration_ms, recorded_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  );
  event.run(
    'e-rule',
    's1',
    null,
    'instruction_load',
    '/rules/a.md',
    null,
    'session_start',
    null,
    base + 1100,
  );
  event.run(
    'e-tool',
    's1',
    't1',
    'tool_result',
    'Bash',
    'success',
    null,
    500,
    base + 2500,
  );
  event.run(
    'e-agent',
    's1',
    't1',
    'subagent_completed',
    'Explore',
    null,
    null,
    4000,
    base + 6000,
  );
  event.run(
    'e-blocked',
    's1',
    't1',
    'hook_execution_complete',
    'PreToolUse',
    'blocked',
    null,
    null,
    base + 2600,
  );
  event.run(
    'e-passed',
    's1',
    't1',
    'hook_execution_complete',
    'PostToolUse',
    'passed',
    null,
    null,
    base + 2700,
  );
  event.run(
    'e-hook-attempt',
    's1',
    null,
    'tool_invocation',
    'Bash',
    'attempt',
    null,
    null,
    base + 2800,
  );
  store.close();
  return { directory, repository: new SqliteUsageRepository(directory) };
}

test('session detail reports tokens, turns and the parallel timeline from stored rows', () => {
  const { directory, repository } = fixture();
  try {
    const session = repository.readSession('s1');

    expect(session).not.toBeNull();
    expect(session).toMatchObject({
      sessionId: 's1',
      projectId: 'proj-x',
      title: 'Exibir título da sessão',
      totals: { requests: 3, input: 160, output: 26 },
      startedAt: base + 1100,
      endedAt: base + 9000,
    });
    expect(session!.turns).toEqual([
      {
        id: 't1',
        startedAt: base + 2000,
        endedAt: base + 3000,
        requests: 2,
        input: 150,
        output: 25,
      },
      {
        id: 't2',
        startedAt: base + 9000,
        endedAt: base + 9000,
        requests: 1,
        input: 10,
        output: 1,
      },
    ]);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('only timeline-relevant events become activities, and a tool bar starts when its duration began', () => {
  const { directory, repository } = fixture();
  try {
    const activities = repository.readSession('s1')!.activities;

    expect(
      activities.map((item) => [item.kind, item.name, item.turnId]),
    ).toEqual([
      ['rule', '/rules/a.md', null],
      ['tool', 'Bash', 't1'],
      ['hook', 'PreToolUse', 't1'],
      ['agent', 'Explore', 't1'],
    ]);
    const tool = activities.find((item) => item.kind === 'tool')!;
    const agent = activities.find((item) => item.kind === 'agent')!;
    expect([tool.startedAt, tool.endedAt, tool.durationMs]).toEqual([
      base + 2000,
      base + 2500,
      500,
    ]);
    expect([agent.startedAt, agent.endedAt]).toEqual([
      base + 2000,
      base + 6000,
    ]);
    expect(activities.find((item) => item.kind === 'hook')!.status).toBe(
      'blocked',
    );
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('an unknown session has no detail, and the session list carries the stored title', () => {
  const { directory, repository } = fixture();
  try {
    expect(repository.readSession('missing')).toBeNull();

    const sessions = repository.read({
      days: 7,
      project: null,
      session: null,
    }).sessions;
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({
      session_id: 's1',
      title: 'Exibir título da sessão',
      last_recorded_at: base + 9000,
    });
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
