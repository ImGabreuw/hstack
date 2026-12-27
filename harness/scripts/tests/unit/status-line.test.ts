import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '@harness/storage/bun';
import {
  recordContextSample,
  writeQuotaSample,
} from '@harness/storage/telemetry';
import {
  formatStatusLine,
  parseStatusInput,
  samplesFrom,
} from '../../status-line/index.ts';

const now = Date.parse('2026-12-27T12:00:00Z');
const inFiveHours = Math.floor((now + 5 * 3600_000) / 1000);
const inTwoDays = Math.floor((now + 2 * 86400_000) / 1000);
const past = Math.floor((now - 60_000) / 1000);

const full = {
  session_id: 'session-a',
  model: { id: 'claude-sonnet-5-6', display_name: 'Sonnet 5.6' },
  context_window: {
    used_percentage: 42,
    context_window_size: 200000,
    total_input_tokens: 84000,
    current_usage: {
      cache_read_input_tokens: 300,
      cache_creation_input_tokens: 100,
    },
  },
  rate_limits: {
    five_hour: { used_percentage: 13, resets_at: inFiveHours },
    seven_day: { used_percentage: 40, resets_at: inTwoDays },
  },
};

test('a full status line shows model, context, and both live windows', () => {
  const line = formatStatusLine(parseStatusInput(full), now);
  expect(line).toStartWith('Sonnet 5.6 · ctx 42% · 5h 13% ↺');
  expect(line).toContain('· 7d 40% ↺');
});

test('missing context and limits render as unknown, never as zero', () => {
  const line = formatStatusLine(
    parseStatusInput({ model: { display_name: 'Haiku' } }),
    now,
  );
  expect(line).toBe('Haiku · ctx — · 5h — · 7d —');
});

test('an expired window is unknown and produces no quota sample', () => {
  const input = parseStatusInput({
    ...full,
    rate_limits: { five_hour: { used_percentage: 90, resets_at: past } },
  });
  expect(formatStatusLine(input, now)).toContain('5h —');
  expect(samplesFrom(input, now).quotas).toEqual([]);
});

test('out-of-range percentages are discarded instead of stored', () => {
  const input = parseStatusInput({
    ...full,
    context_window: { used_percentage: 150 },
    rate_limits: { five_hour: { used_percentage: -4, resets_at: inFiveHours } },
  });
  expect(input.contextUsed).toBeNull();
  expect(input.fiveHour).toBeNull();
});

test('malformed input still yields a renderable line', () => {
  expect(formatStatusLine(parseStatusInput(null), now)).toBe(
    'Claude · ctx — · 5h — · 7d —',
  );
});

test('context is sampled only with a session, and quota samples carry reset times in milliseconds', () => {
  const withSession = samplesFrom(parseStatusInput(full), now);
  expect(withSession.context?.session).toBe('session-a');
  expect(
    withSession.quotas.find((q) => q.window === 'five_hour')?.resetsAt,
  ).toBe(inFiveHours * 1000);

  const withoutSession = samplesFrom(
    parseStatusInput({ ...full, session_id: undefined }),
    now,
  );
  expect(withoutSession.context).toBeNull();
});

test('repeated refreshes inside the coalescing window write one row, and a changed value writes another', () => {
  const dir = mkdtempSync(join(tmpdir(), 'status-line-'));
  const store = new Store(dir);
  try {
    const sample = samplesFrom(parseStatusInput(full), now);
    const quota = sample.quotas[0]!;
    expect(writeQuotaSample(store, quota)).toBe(true);
    expect(writeQuotaSample(store, { ...quota, observedAt: now + 5_000 })).toBe(
      false,
    );
    expect(
      writeQuotaSample(store, {
        ...quota,
        observedAt: now + 5_000,
        usedPercentage: 14,
      }),
    ).toBe(true);

    const context = sample.context!;
    expect(recordContextSample(store, context)).toBe(true);
    expect(
      recordContextSample(store, { ...context, observedAt: now + 10_000 }),
    ).toBe(false);
    expect(
      recordContextSample(store, { ...context, observedAt: now + 40_000 }),
    ).toBe(true);

    const quotaRows = store.db
      .query<{ n: number }, []>('SELECT COUNT(*) n FROM quota_samples')
      .get();
    const contextRows = store.db
      .query<{ n: number }, []>('SELECT COUNT(*) n FROM context_samples')
      .get();
    expect(quotaRows?.n).toBe(2);
    expect(contextRows?.n).toBe(2);
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
