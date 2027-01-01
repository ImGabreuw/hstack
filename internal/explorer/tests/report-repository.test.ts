import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SourceStore } from '@hstack/storage/bun';
import { SqliteUsageRepository } from '@hstack/storage/node';

const DAY_MS = 86_400_000;
// Inside the 7-day window.
const base = Date.now() - 3_600_000;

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

function finding(id: string, detector: string, overrides: Record<string, unknown>) {
  return {
    finding_id: `${detector}:${id}`,
    detector,
    detector_version: 1,
    scope: 'session',
    session_id: 's1',
    window_start: base,
    window_end: base + 9000,
    occurrences: 1,
    estimated_tokens: 500,
    evidence: '{"requests": 3}',
    computed_at: base,
    ...overrides,
  };
}

// Telemetry with one session in project 1, one report_session baseline of 70,000 tokens, and findings.
function fixture(): SqliteUsageRepository {
  const directory = mkdtempSync(join(tmpdir(), 'report-repo-'));
  const db = new SourceStore(directory).db;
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
      transform_version: 2,
    },
  ]);
  rows('report_session', [
    {
      session_id: 's1',
      project_id: 1,
      day: '2027-01-01',
      prompts: 1,
      requests: 3,
      input_tokens: 10,
      output_tokens: 10,
      cache_read_tokens: 10,
      cache_write_tokens: 10,
      baseline_context_tokens: 70_000,
      compactions: 0,
      incomplete_requests: 0,
    },
  ]);
  rows('report_finding', [
    finding('in-window', 'heavy_initial_context', { estimated_tokens: 500 }),
    finding('too-old', 'heavy_initial_context', {
      window_start: base - 30 * DAY_MS,
      window_end: base - 30 * DAY_MS,
      estimated_tokens: 900,
    }),
    finding('unsized', 'large_tool_result_kept', {
      session_id: 's1',
      estimated_tokens: null,
    }),
  ]);
  return new SqliteUsageRepository(directory);
}

const detectorNamed = (report: ReturnType<SqliteUsageRepository['report']>, name: string) =>
  report.detectors.find((detector) => detector.name === name)!;

test('the report counts findings inside the window and sums their estimates', () => {
  const heavy = detectorNamed(fixture().report({ days: 7, project: null }), 'heavy_initial_context');

  expect(heavy.findings).toBe(1);
  expect(heavy.estimatedTokens).toBe(500);
  expect(heavy.top[0]).toMatchObject({
    sessionId: 's1',
    sessionTitle: 'Exibir título da sessão',
    evidence: { requests: 3 },
  });
});

test('a detector whose findings have no size reports no total', () => {
  const large = detectorNamed(fixture().report({ days: 7, project: null }), 'large_tool_result_kept');

  expect(large.findings).toBe(1);
  expect(large.estimatedTokens).toBeNull();
});

test('the histogram places each session first-request context against its threshold', () => {
  const histogram = detectorNamed(fixture().report({ days: 7, project: null }), 'heavy_initial_context')
    .histogram;

  expect(histogram).toMatchObject({
    samples: 1,
    median: 70_000,
    atOrAboveThreshold: 1,
    axisMax: 120_000,
    overflow: 0,
  });
});

test('a project filter excludes findings of other projects', () => {
  const report = fixture().report({ days: 7, project: '2' });

  expect(detectorNamed(report, 'heavy_initial_context').findings).toBe(0);
  expect(report.detectors).toHaveLength(9);
});

test('a directory without telemetry reports every detector with nothing in it', () => {
  const directory = mkdtempSync(join(tmpdir(), 'report-empty-'));
  try {
    const report = new SqliteUsageRepository(directory).report({ days: 7, project: null });

    expect(report.detectors).toHaveLength(9);
    expect(report.detectors.every((detector) => detector.findings === 0)).toBe(true);
    expect(detectorNamed(report, 'heavy_initial_context').histogram?.samples).toBe(0);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});
