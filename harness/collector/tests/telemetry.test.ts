import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '@harness/storage/bun';
import { createFetchHandler } from '../src/http.ts';

type Value = string | number | boolean;

function attrs(values: Record<string, Value>) {
  return Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === 'number'
        ? { intValue: value }
        : typeof value === 'boolean'
          ? { boolValue: value }
          : { stringValue: value },
  }));
}

function logsBody(records: Record<string, Value>[]) {
  return {
    resourceLogs: [
      {
        resource: { attributes: attrs({ 'service.name': 'claude-code' }) },
        scopeLogs: [
          {
            logRecords: records.map((record) => ({
              timeUnixNano: '1767000000000000000',
              attributes: attrs(record),
            })),
          },
        ],
      },
    ],
  };
}

function metricsBody(
  points: {
    type: string;
    value: number;
    start: string;
    end: string;
    temporality?: number;
  }[],
) {
  return {
    resourceMetrics: [
      {
        scopeMetrics: [
          {
            metrics: [
              {
                name: 'claude_code.token.usage',
                sum: {
                  aggregationTemporality: points[0]?.temporality ?? 1,
                  isMonotonic: true,
                  dataPoints: points.map((point) => ({
                    attributes: attrs({
                      type: point.type,
                      'session.id': 'session-a',
                      model: 'claude-sonnet-5-6',
                      'app.version': '2.1.0',
                      'user.email': 'person@example.com',
                      'user.id': 'user-secret',
                    }),
                    startTimeUnixNano: point.start,
                    timeUnixNano: point.end,
                    asInt: point.value,
                  })),
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

function withStore(
  run: (
    store: Store,
    post: (path: string, body: unknown) => Promise<Response>,
    get: () => Promise<Response>,
  ) => Promise<void>,
) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'collector-'));
    const store = new Store(dir);
    const handler = createFetchHandler(store);
    const post = (path: string, body: unknown) =>
      handler(
        new Request(`http://127.0.0.1:4318${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    const get = () => handler(new Request('http://127.0.0.1:4318/health'));
    try {
      await run(store, post, get);
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  'tool results sharing one API request stay separate and success strings are parsed',
  withStore(async (store, post) => {
    const common = {
      'session.id': 's1',
      'prompt.id': 'p1',
      request_id: 'req-1',
    };
    const response = await post(
      '/v1/logs',
      logsBody([
        {
          ...common,
          'event.name': 'tool_result',
          tool_name: 'Bash',
          tool_use_id: 'tu-1',
          success: 'true',
          duration_ms: '12',
          'event.sequence': 1,
        },
        {
          ...common,
          'event.name': 'tool_result',
          tool_name: 'Read',
          tool_use_id: 'tu-2',
          success: 'false',
          duration_ms: '3',
          'event.sequence': 2,
        },
      ]),
    );
    expect(response.status).toBe(200);
    const rows = store.db
      .query<
        { component: string; status: string; duration_ms: number },
        []
      >('SELECT component, status, duration_ms FROM telemetry_events WHERE kind=? ORDER BY component')
      .all('tool_result');
    expect(rows).toEqual([
      { component: 'Bash', status: 'success', duration_ms: 12 },
      { component: 'Read', status: 'failure', duration_ms: 3 },
    ]);
  }),
);

test(
  'a replayed API request is stored once and prompt, email and tool input are never stored',
  withStore(async (store, post) => {
    const record = {
      'session.id': 's1',
      'prompt.id': 'p1',
      'event.name': 'api_request',
      request_id: 'req-9',
      model: 'claude-sonnet-5-6',
      input_tokens: 800,
      output_tokens: 12,
      cache_read_tokens: 300,
      cache_creation_tokens: 100,
      'user.email': 'person@example.com',
      prompt: 'SECRET PROMPT TEXT',
      tool_input: 'SECRET COMMAND',
    };
    await post('/v1/logs', logsBody([record]));
    await post('/v1/logs', logsBody([record]));
    const row = store.db
      .query<
        { n: number; input_tokens: number; cache_read_tokens: number },
        []
      >('SELECT COUNT(*) n, MAX(input_tokens) input_tokens, MAX(cache_read_tokens) cache_read_tokens FROM observed_requests')
      .get();
    expect(row).toEqual({ n: 1, input_tokens: 800, cache_read_tokens: 300 });
    const everything = JSON.stringify(
      store.db.query('SELECT * FROM model_requests').all(),
    );
    expect(everything).not.toContain('SECRET');
    expect(everything).not.toContain('person@example.com');
  }),
);

test(
  'delta token points are stored once across replays and cumulative points are rejected',
  withStore(async (store, post) => {
    const delta = metricsBody([
      {
        type: 'input',
        value: 500,
        start: '1767000000000000000',
        end: '1767000060000000000',
      },
      {
        type: 'output',
        value: 40,
        start: '1767000000000000000',
        end: '1767000060000000000',
      },
    ]);
    const first = await post('/v1/metrics', delta);
    const replay = await post('/v1/metrics', delta);
    expect(first.status).toBe(200);
    expect(replay.status).toBe(200);
    const totals = store.db
      .query<
        { dimension: string; total: number },
        []
      >('SELECT dimension, SUM(value) total FROM metric_points GROUP BY dimension ORDER BY dimension')
      .all();
    expect(totals).toEqual([
      { dimension: 'input', total: 500 },
      { dimension: 'output', total: 40 },
    ]);

    const cumulative = metricsBody([
      {
        type: 'input',
        value: 9999,
        start: '1767000000000000000',
        end: '1767000120000000000',
        temporality: 2,
      },
    ]);
    const rejected = await post('/v1/metrics', cumulative);
    expect(await rejected.json()).toEqual({
      partialSuccess: {
        rejectedDataPoints: '1',
        errorMessage: 'Only delta sums of allowlisted metrics are accepted',
      },
    });
    const count = store.db
      .query<{ n: number }, []>('SELECT COUNT(*) n FROM metric_points')
      .get();
    expect(count?.n).toBe(2);
    expect(
      JSON.stringify(store.db.query('SELECT * FROM metric_points').all()),
    ).not.toContain('person@example.com');
  }),
);

test(
  'health reports accepted counts and last accepted time without session content',
  withStore(async (_store, post, get) => {
    await post(
      '/v1/logs',
      logsBody([
        {
          'session.id': 's1',
          'event.name': 'tool_decision',
          tool_name: 'Bash',
          tool_use_id: 'tu-9',
          decision: 'accept',
        },
      ]),
    );
    const health = await (await get()).json();
    expect(health.ok).toBe(true);
    expect(health.logs.accepted).toBe(1);
    expect(health.logs.lastAcceptedAt).toBeNumber();
    expect(JSON.stringify(health)).not.toContain('s1');
  }),
);
