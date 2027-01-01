import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Database } from 'bun:sqlite';
import { SourceStore } from '@hstack/storage/bun';
import { pruneSource } from '@hstack/storage/source';
import { createFetchHandler } from '../src/http.ts';

const str = (value: string) => ({ stringValue: value });
const kv = (values: Record<string, string>) =>
  Object.entries(values).map(([key, value]) => ({ key, value: str(value) }));

function logBody(attributes: Record<string, string>) {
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
            logRecords: [
              {
                timeUnixNano: '1767000000000000000',
                attributes: kv({ ...attributes, 'user.id': 'user-secret' }),
              },
            ],
          },
        ],
      },
    ],
  };
}

function withSource(
  run: (
    source: SourceStore,
    post: (path: string, body: unknown) => Promise<Response>,
    dir: string,
  ) => Promise<void>,
) {
  return async () => {
    const dir = mkdtempSync(join(tmpdir(), 'collector-source-'));
    const source = new SourceStore(dir);
    const handler = createFetchHandler(source);
    const post = (path: string, body: unknown) =>
      handler(
        new Request(`http://127.0.0.1:4318${path}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
      );
    try {
      await run(source, post, dir);
    } finally {
      source.close();
      rmSync(dir, { recursive: true, force: true });
    }
  };
}

const promptAttributes = {
  'session.id': 's1',
  'event.name': 'claude_code.user_prompt',
  'prompt.id': 'p1',
  prompt: 'explain the schema',
};

test(
  'stores the original record and drops account identity',
  withSource(async (source, post) => {
    expect((await post('/v1/logs', logBody(promptAttributes))).status).toBe(
      200,
    );

    const row = source.db
      .query<
        { name: string; session_id: string; payload: string; resource: string },
        []
      >(
        `SELECT r.name, r.session_id, r.payload, res.payload AS resource
         FROM source_otel_record r JOIN source_otel_resource res USING(resource_id)`,
      )
      .get();

    expect(row?.name).toBe('user_prompt');
    expect(row?.session_id).toBe('s1');
    expect(row?.payload).toContain('explain the schema');
    expect(row?.payload).not.toContain('user-secret');
    expect(row?.resource).toContain('claude-code');
    expect(row?.resource).not.toContain('person@example.com');
  }),
);

test(
  'a retried export stores each record once',
  withSource(async (source, post) => {
    await post('/v1/logs', logBody(promptAttributes));
    await post('/v1/logs', logBody(promptAttributes));

    const count = source.db
      .query<{ n: number }, []>('SELECT count(*) AS n FROM source_otel_record')
      .get();
    expect(count?.n).toBe(1);
  }),
);

test(
  'marks the session for processing and skips records without identity',
  withSource(async (source, post) => {
    await post(
      '/v1/logs',
      logBody({ 'event.name': 'claude_code.user_prompt' }),
    );
    await post('/v1/logs', logBody(promptAttributes));

    const queued = source.db
      .query<{ session_id: string }, []>(
        'SELECT session_id FROM processing_queue',
      )
      .all();
    expect(queued.map((row) => row.session_id)).toEqual(['s1']);

    const stored = source.db
      .query<{ n: number }, []>('SELECT count(*) AS n FROM source_otel_record')
      .get();
    expect(stored?.n).toBe(1);
  }),
);

test(
  'stores delta metric points without account identity',
  withSource(async (source, post) => {
    const response = await post('/v1/metrics', {
      resourceMetrics: [
        {
          resource: { attributes: kv({ 'user.email': 'person@example.com' }) },
          scopeMetrics: [
            {
              metrics: [
                {
                  name: 'claude_code.token.usage',
                  sum: {
                    aggregationTemporality: 1,
                    isMonotonic: true,
                    dataPoints: [
                      {
                        attributes: kv({
                          type: 'input',
                          'session.id': 's2',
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
    });
    expect(response.status).toBe(200);

    const row = source.db
      .query<{ signal: string; session_id: string; payload: string }, []>(
        'SELECT signal, session_id, payload FROM source_otel_record',
      )
      .get();
    expect(row?.signal).toBe('metric');
    expect(row?.session_id).toBe('s2');
    expect(row?.payload).toContain('claude_code.token.usage');
    expect(row?.payload).not.toContain('user-secret');
  }),
);

test(
  'prunes records past the retention window and their unused resources',
  withSource(async (source, post) => {
    await post('/v1/logs', logBody(promptAttributes));
    const day = 86400000;

    pruneSource(source.db, 30, Date.now() + 31 * day);

    const records = source.db
      .query<{ n: number }, []>('SELECT count(*) AS n FROM source_otel_record')
      .get();
    const resources = source.db
      .query<{ n: number }, []>(
        'SELECT count(*) AS n FROM source_otel_resource',
      )
      .get();
    expect(records?.n).toBe(0);
    expect(resources?.n).toBe(0);
  }),
);

test('the telemetry database holds the four source tables', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'collector-file-'));
  const source = new SourceStore(dir);
  try {
    const tables = new Database(join(dir, 'telemetry.sqlite'))
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'source_%'",
      )
      .all()
      .map((row) => row.name)
      .sort();
    expect(tables).toEqual([
      'source_otel_record',
      'source_otel_resource',
      'source_transcript_file',
      'source_transcript_line',
    ]);
  } finally {
    source.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
