import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { SourceStore } from '@hstack/storage/bun';
import { createFetchHandler } from '../src/http.ts';

const kv = (values: Record<string, string | number>) =>
  Object.entries(values).map(([key, value]) => ({
    key,
    value:
      typeof value === 'number' ? { intValue: value } : { stringValue: value },
  }));

function logs(records: Record<string, string | number>[]) {
  return {
    resourceLogs: [
      {
        resource: {
          attributes: kv({
            'service.name': 'claude-code',
            'user.email': 'person@example.com',
          }),
        },
        scopeLogs: [
          {
            logRecords: records.map((record) => ({
              timeUnixNano: '1767000000000000000',
              attributes: kv({ ...record, 'user.id': 'user-secret' }),
            })),
          },
        ],
      },
    ],
  };
}

function metrics(temporality: number) {
  return {
    resourceMetrics: [
      {
        scopeMetrics: [
          {
            metrics: [
              {
                name: 'claude_code.token.usage',
                sum: {
                  aggregationTemporality: temporality,
                  isMonotonic: true,
                  dataPoints: [
                    {
                      attributes: kv({
                        type: 'input',
                        'session.id': 's-metric',
                        'user.id': 'user-secret',
                      }),
                      startTimeUnixNano: '1767000000000000000',
                      timeUnixNano: '1767000060000000000',
                      asInt: 42,
                    },
                  ],
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

function withHandler(
  run: (
    post: (path: string, body: unknown, origin?: string) => Promise<Response>,
    source: SourceStore,
    health: () => Promise<Record<string, any>>,
  ) => Promise<void>,
) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'collector-ingest-'));
    const source = new SourceStore(dir);
    const handler = createFetchHandler(source);
    const post = (path: string, body: unknown, origin?: string) =>
      handler(
        new Request(`http://127.0.0.1:4318${path}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(origin ? { origin } : {}),
          },
          body: JSON.stringify(body),
        }),
      );
    const health = async () =>
      (await handler(new Request('http://127.0.0.1:4318/health'))).json();
    try {
      await run(post, source, health);
    } finally {
      source.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

test(
  'a log record with a session is stored and counted as accepted',
  withHandler(async (post, _source, health) => {
    const response = await post(
      '/v1/logs',
      logs([{ 'session.id': 's1', 'event.name': 'claude_code.user_prompt', prompt: 'hello' }]),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({});

    const counts = await health();
    expect(counts.logs.accepted).toBe(1);
    expect(counts.logs.rejected).toBe(0);
  }),
);

test(
  'a record without a session is rejected and reported to the sender',
  withHandler(async (post) => {
    const response = await post(
      '/v1/logs',
      logs([{ 'event.name': 'claude_code.user_prompt' }]),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      partialSuccess: {
        rejectedLogRecords: '1',
        errorMessage: 'Missing session or event name',
      },
    });
  }),
);

test(
  'account identity never reaches the stored payload',
  withHandler(async (post, source) => {
    await post(
      '/v1/logs',
      logs([{ 'session.id': 's1', 'event.name': 'claude_code.api_request' }]),
    );
    const rows = source.db
      .query<{ payload: string; resource: string }, []>(
        'SELECT r.payload, res.payload AS resource FROM source_otel_record r JOIN source_otel_resource res USING (resource_id)',
      )
      .all();
    expect(rows).toHaveLength(1);
    const stored = rows[0]!.payload + rows[0]!.resource;
    expect(stored).not.toContain('user-secret');
    expect(stored).not.toContain('person@example.com');
  }),
);

test(
  'delta metric points are stored, and cumulative points are refused',
  withHandler(async (post, source) => {
    const accepted = await post('/v1/metrics', metrics(1));
    expect(accepted.status).toBe(200);
    expect(await accepted.json()).toEqual({});

    const refused = await post('/v1/metrics', metrics(2));
    expect(await refused.json()).toEqual({
      partialSuccess: {
        rejectedDataPoints: '1',
        errorMessage: 'Only delta sums of allowlisted metrics are accepted',
      },
    });

    const stored = source.db
      .query<{ n: number; session_id: string }, []>(
        'SELECT count(*) AS n, max(session_id) AS session_id FROM source_otel_record WHERE signal = \'metric\'',
      )
      .get();
    expect(stored).toEqual({ n: 1, session_id: 's-metric' });
  }),
);

test(
  'a request with an Origin header is refused',
  withHandler(async (post) => {
    const response = await post(
      '/v1/logs',
      logs([{ 'session.id': 's1', 'event.name': 'claude_code.user_prompt' }]),
      'http://evil.example',
    );
    expect(response.status).toBe(403);
  }),
);

test(
  'a storage failure answers 503 with Retry-After, and health counts it',
  withHandler(async (post, source, health) => {
    source.close();
    const response = await post(
      '/v1/logs',
      logs([{ 'session.id': 's1', 'event.name': 'claude_code.user_prompt' }]),
    );
    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('1');
    expect((await health()).databaseFailures).toBe(1);
  }),
);
