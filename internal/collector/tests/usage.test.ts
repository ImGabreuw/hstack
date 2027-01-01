import { test, expect } from 'bun:test';
import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SourceStore } from '@hstack/storage/bun';
import { writeSourceRecords } from '@hstack/storage/source';
import { syncTranscripts } from '../src/transcripts.ts';
import { processUsageQueue } from '../src/usage/rebuild.ts';
import { activityKindOf } from '../src/usage/report.ts';

const SESSION = 'sess-usage';
const at = (minute: number) =>
  new Date(Date.UTC(2026, 11, 30, 10, minute)).toISOString();

const line = (value: Record<string, unknown>) => JSON.stringify(value) + '\n';

function withStore(
  run: (
    source: SourceStore,
    projects: string,
    write: (name: string, lines: string[]) => void,
  ) => void,
) {
  return () => {
    const dir = mkdtempSync(join(tmpdir(), 'collector-usage-'));
    const projects = join(dir, 'projects');
    const project = join(projects, '-work-app');
    mkdirSync(project, { recursive: true });
    const source = new SourceStore(dir);
    const write = (name: string, lines: string[]) =>
      writeFileSync(join(project, name), lines.join(''));
    try {
      run(source, projects, write);
    } finally {
      source.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

function ingest(source: SourceStore, projects: string) {
  syncTranscripts(source.db, projects);
  processUsageQueue(source.db);
}

const usage = (input: number, output: number, read: number, write = 0) => ({
  input_tokens: input,
  output_tokens: output,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  cache_creation: {},
});

function baseSession(): string[] {
  return [
    line({
      type: 'user',
      sessionId: SESSION,
      promptId: 'p1',
      cwd: '/work/app',
      timestamp: at(0),
      message: { content: 'read the doc' },
    }),
    line({
      type: 'assistant',
      sessionId: SESSION,
      requestId: 'r1',
      timestamp: at(1),
      message: {
        id: 'm1',
        model: 'claude-sonnet-5-6',
        usage: usage(100, 20, 0, 50),
        content: [
          {
            type: 'tool_use',
            id: 't1',
            name: 'Read',
            input: { file_path: '/work/app/a.md' },
          },
        ],
      },
    }),
    line({
      type: 'user',
      sessionId: SESSION,
      promptId: 'p1',
      timestamp: at(2),
      message: {
        content: [
          {
            type: 'tool_result',
            tool_use_id: 't1',
            content: 'x'.repeat(240),
            is_error: false,
          },
        ],
      },
    }),
    line({
      type: 'assistant',
      sessionId: SESSION,
      requestId: 'r2',
      timestamp: at(3),
      message: {
        id: 'm2',
        model: 'claude-sonnet-5-6',
        usage: usage(200, 10, 100),
        content: [{ type: 'text', text: 'done' }],
      },
    }),
  ];
}

test(
  'one request per API call, with context growth and attributed categories',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);
    const db = source.db;

    const requests = db
      .query<
        { request_id: string; growth: number },
        []
      >('SELECT request_id, context_growth_tokens AS growth FROM usage_request ORDER BY thread_seq')
      .all();
    expect(requests.map((r) => r.request_id)).toEqual(['r1', 'r2']);
    // r1 context is 150 and r2 context is 300, so the growth of r2 is 150.
    expect(requests[1]?.growth).toBe(150);

    const tool = db
      .query<
        { outcome: string; result_chars: number },
        []
      >("SELECT outcome, result_chars FROM usage_tool_call WHERE tool_use_id = 't1'")
      .get();
    expect(tool).toEqual({ outcome: 'success', result_chars: 240 });

    const resource = db
      .query<
        { locator: string; access: string },
        []
      >('SELECT r.locator, x.access FROM usage_tool_call_resource x JOIN usage_resource r USING (resource_id)')
      .get();
    expect(resource).toEqual({ locator: '/work/app/a.md', access: 'read' });

    // The tool result is 240 characters, about 100 tokens. The growth of r2 covers it in full.
    const toolResult = db
      .query<
        { tokens: number },
        []
      >("SELECT attributed_tokens AS tokens FROM usage_context_item WHERE category = 'tool_result'")
      .get();
    expect(toolResult?.tokens).toBe(100);
  }),
);

test(
  'a compaction makes the next request count its full context as growth',
  withStore((source, projects, write) => {
    const lines = baseSession();
    lines.push(
      line({
        type: 'system',
        subtype: 'compact_boundary',
        uuid: 'c1',
        sessionId: SESSION,
        timestamp: at(4),
        compactMetadata: {
          trigger: 'auto',
          preTokens: 900,
          postTokens: 120,
          durationMs: 4000,
        },
      }),
      line({
        type: 'assistant',
        sessionId: SESSION,
        requestId: 'r3',
        timestamp: at(5),
        message: { id: 'm3', usage: usage(120, 5, 0), content: [] },
      }),
    );
    write(`${SESSION}.jsonl`, lines);
    ingest(source, projects);

    const growth = source.db
      .query<
        { growth: number },
        []
      >("SELECT context_growth_tokens AS growth FROM usage_request WHERE request_id = 'r3'")
      .get();
    expect(growth?.growth).toBe(120);

    const compaction = source.db
      .query<
        { trigger: string; next_thread_seq: number },
        []
      >('SELECT trigger, next_thread_seq FROM usage_compaction')
      .get();
    expect(compaction).toEqual({ trigger: 'auto', next_thread_seq: 3 });
  }),
);

test(
  'OTel timing joins the transcript request, and OTel-only requests are kept as auxiliary',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);

    const otel = (
      requestId: string,
      attributes: Record<string, string | number>,
    ) => ({
      signal: 'log' as const,
      name: 'api_request',
      session: SESSION,
      occurredAt: Date.UTC(2026, 11, 30, 10, 6),
      resource: '{}',
      payload: JSON.stringify({
        attributes: [
          { key: 'request_id', value: { stringValue: requestId } },
          ...Object.entries(attributes).map(([key, value]) => ({
            key,
            value:
              typeof value === 'number'
                ? { intValue: value }
                : { stringValue: value },
          })),
        ],
      }),
    });
    writeSourceRecords(
      source.db,
      [
        otel('r1', { duration_ms: 1234, model: 'claude-sonnet-5-6' }),
        otel('r9', {
          query_source: 'prompt_suggestion',
          model: 'claude-haiku-5-5',
          input_tokens: 40,
          output_tokens: 5,
        }),
      ],
      Date.now(),
    );
    processUsageQueue(source.db);

    const joined = source.db
      .query<
        { from_otel: number; from_transcript: number; duration_ms: number },
        []
      >("SELECT from_otel, from_transcript, duration_ms FROM usage_request WHERE request_id = 'r1'")
      .get();
    expect(joined).toEqual({
      from_otel: 1,
      from_transcript: 1,
      duration_ms: 1234,
    });

    const auxiliary = source.db
      .query<
        { query_class: string; from_otel: number; from_transcript: number },
        []
      >("SELECT query_class, from_otel, from_transcript FROM usage_request WHERE request_id = 'r9'")
      .get();
    expect(auxiliary).toEqual({
      query_class: 'auxiliary',
      from_otel: 1,
      from_transcript: 0,
    });
  }),
);

test(
  'rebuilding the same transcript gives the same rows',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);
    const snapshot = () =>
      source.db
        .query<
          { n: number; c: number },
          []
        >('SELECT count(*) AS n, coalesce(sum(carried_tokens), 0) AS c FROM usage_context_item')
        .get();
    const first = snapshot();

    // Mark the session again so the rebuild runs on the same source rows.
    source.db
      .query(
        'INSERT OR REPLACE INTO processing_queue (session_id, marked_at) VALUES (?, 0)',
      )
      .run(SESSION);
    processUsageQueue(source.db);
    expect(snapshot()).toEqual(first);
  }),
);

test(
  'a subagent thread records its parent session and spawn metadata',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    const subagentDir = join(projects, '-work-app', SESSION, 'subagents');
    mkdirSync(subagentDir, { recursive: true });
    writeFileSync(
      join(subagentDir, 'agent-a1.jsonl'),
      line({
        type: 'assistant',
        sessionId: SESSION,
        requestId: 'rs1',
        timestamp: at(2),
        message: { id: 'ms1', usage: usage(50, 5, 0), content: [] },
      }),
    );
    writeFileSync(
      join(subagentDir, 'agent-a1.meta.json'),
      JSON.stringify({
        agentType: 'Explore',
        toolUseId: 'toolu_spawn',
        spawnDepth: 1,
      }),
    );
    ingest(source, projects);

    const thread = source.db
      .query<
        { kind: string; parent_thread_id: string; spawn_tool_use_id: string },
        []
      >("SELECT kind, parent_thread_id, spawn_tool_use_id FROM usage_thread WHERE kind = 'subagent'")
      .get();
    expect(thread).toEqual({
      kind: 'subagent',
      parent_thread_id: SESSION,
      spawn_tool_use_id: 'toolu_spawn',
    });

    const sub = source.db
      .query<
        { query_class: string },
        []
      >("SELECT query_class FROM usage_request WHERE request_id = 'rs1'")
      .get();
    expect(sub?.query_class).toBe('subagent');
  }),
);

test(
  'a line appended later adds one request and keeps the earlier ones',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);
    appendFileSync(
      join(projects, '-work-app', `${SESSION}.jsonl`),
      line({
        type: 'assistant',
        sessionId: SESSION,
        requestId: 'r4',
        timestamp: at(7),
        message: { id: 'm4', usage: usage(10, 1, 0), content: [] },
      }),
    );
    ingest(source, projects);
    const count = source.db
      .query<{ n: number }, []>('SELECT count(*) AS n FROM usage_request')
      .get();
    expect(count?.n).toBe(3);
  }),
);

test('activity kind follows the tools a prompt used', () => {
  expect(activityKindOf({ tools: [], edits: [], invokes: [] })).toBe('chat');
  expect(
    activityKindOf({
      tools: [{ name: 'Read', outcome: 'success' }],
      edits: [],
      invokes: [],
    }),
  ).toBe('explore');
  expect(
    activityKindOf({
      tools: [{ name: 'Edit', outcome: 'success' }],
      edits: [{ extension: '.ts' }],
      invokes: [],
    }),
  ).toBe('implement');
  expect(
    activityKindOf({
      tools: [{ name: 'Edit', outcome: 'success' }],
      edits: [{ extension: '.md' }],
      invokes: [],
    }),
  ).toBe('docs');
  expect(
    activityKindOf({
      tools: [
        { name: 'Bash', outcome: 'failure' },
        { name: 'Edit', outcome: 'success' },
      ],
      edits: [{ extension: '.ts' }],
      invokes: [],
    }),
  ).toBe('debug');
  expect(
    activityKindOf({
      tools: [{ name: 'Bash', outcome: 'success' }],
      edits: [],
      invokes: [],
    }),
  ).toBe('operate');
  expect(
    activityKindOf({
      tools: [{ name: 'Agent', outcome: 'success' }],
      edits: [],
      invokes: [{ kind: 'agent', name: 'code-review' }],
    }),
  ).toBe('review');
});

test(
  'a session with only OTel records is kept, with no transcript, and its skill is linked',
  withStore((source, projects) => {
    writeSourceRecords(
      source.db,
      [
        {
          signal: 'log' as const,
          name: 'api_request',
          session: SESSION,
          occurredAt: Date.UTC(2026, 11, 30, 10, 6),
          resource: '{}',
          payload: JSON.stringify({
            attributes: [
              { key: 'request_id', value: { stringValue: 'only-otel' } },
              {
                key: 'query_source',
                value: { stringValue: 'repl_main_thread' },
              },
              { key: 'model', value: { stringValue: 'claude-sonnet-5-6' } },
              { key: 'input_tokens', value: { intValue: 40 } },
              { key: 'output_tokens', value: { intValue: 5 } },
              { key: 'skill.name', value: { stringValue: 'e2e-skill' } },
            ],
          }),
        },
      ],
      Date.now(),
    );
    ingest(source, projects);

    expect(
      source.db
        .query<
          { has_otel: number; has_transcript: number; started_at: number },
          []
        >(`SELECT has_otel, has_transcript, started_at FROM usage_session WHERE session_id = '${SESSION}'`)
        .get(),
    ).toEqual({
      has_otel: 1,
      has_transcript: 0,
      started_at: Date.UTC(2026, 11, 30, 10, 6),
    });

    expect(
      source.db
        .query<
          {
            query_class: string;
            from_otel: number;
            from_transcript: number;
            input_tokens: number;
            skill: string;
          },
          []
        >(
          `SELECT r.query_class, r.from_otel, r.from_transcript, r.input_tokens, c.name AS skill
           FROM usage_request r JOIN usage_component c ON c.component_id = r.skill_component_id
           WHERE r.request_id = 'only-otel'`,
        )
        .get(),
    ).toEqual({
      query_class: 'main',
      from_otel: 1,
      from_transcript: 0,
      input_tokens: 40,
      skill: 'e2e-skill',
    });
  }),
);

test(
  'a skill listing records each skill line length, and hook context belongs to its hook',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, [
      line({
        type: 'user',
        sessionId: SESSION,
        promptId: 'p1',
        cwd: '/work/app',
        timestamp: at(0),
        message: { content: 'hello' },
      }),
      line({
        type: 'attachment',
        sessionId: SESSION,
        timestamp: at(1),
        rendered: 'listing',
        attachment: {
          type: 'skill_listing',
          // "- alpha: one" is 12 characters, and the listing adds one newline.
          content: '- alpha: one\n- beta: two\n',
          names: ['alpha', 'gamma'],
        },
      }),
      line({
        type: 'attachment',
        sessionId: SESSION,
        timestamp: at(2),
        rendered: 'hook context',
        attachment: {
          type: 'hook_additional_context',
          content: ['context'],
          hookName: 'SessionStart',
        },
      }),
      line({
        type: 'assistant',
        sessionId: SESSION,
        requestId: 'r1',
        timestamp: at(3),
        message: { id: 'm1', model: 'claude-sonnet-5-6', usage: usage(100, 20, 0, 0), content: [] },
      }),
    ]);
    ingest(source, projects);

    expect(
      source.db
        .query<{ name: string; listing_chars: number | null }, []>(
          `SELECT c.name, l.listing_chars FROM usage_component_listing l
           JOIN usage_component c ON c.component_id = l.component_id ORDER BY c.name`,
        )
        .all(),
    ).toEqual([
      { name: 'alpha', listing_chars: 13 },
      { name: 'gamma', listing_chars: null },
    ]);

    expect(
      source.db
        .query<{ kind: string; name: string }, []>(
          `SELECT c.kind, c.name FROM usage_context_item i
           JOIN usage_component c ON c.component_id = i.component_id
           WHERE i.category = 'hook_context'`,
        )
        .all(),
    ).toEqual([{ kind: 'hook', name: 'SessionStart' }]);
  }),
);

test(
  'a session derived by an older transform is rebuilt',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);
    source.db.query('UPDATE usage_session SET transform_version = 1').run();

    processUsageQueue(source.db);

    expect(
      source.db
        .query<{ transform_version: number }, []>('SELECT transform_version FROM usage_session')
        .get(),
    ).toEqual({ transform_version: 2 });
  }),
);

test(
  'a session whose source is purged keeps its rows and its old transform version',
  withStore((source, projects, write) => {
    write(`${SESSION}.jsonl`, baseSession());
    ingest(source, projects);
    const requests = () =>
      source.db.query<{ n: number }, []>('SELECT COUNT(*) AS n FROM usage_request').get()?.n;
    const before = requests();
    source.db.query('UPDATE usage_session SET transform_version = 1, source_purged_at = 1').run();

    processUsageQueue(source.db);

    expect(
      source.db
        .query<{ transform_version: number }, []>('SELECT transform_version FROM usage_session')
        .get(),
    ).toEqual({ transform_version: 1 });
    expect(requests()).toBe(before);
  }),
);
