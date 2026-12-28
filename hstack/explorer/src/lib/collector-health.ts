export const CONSECUTIVE_FAILURES_BEFORE_ALERT = 3;

export type Counts = {
  accepted: number;
  rejected: number;
  lastAcceptedAt: number | null;
};

export type CollectorHealth = {
  uptimeSeconds: number;
  logs: Counts;
  metrics: Counts;
  databaseFailures: number;
};

export type CollectorSnapshot =
  | ({ status: 'up'; checkedAt: number } & CollectorHealth)
  | { status: 'down'; checkedAt: number; reason: string }
  | { status: 'disabled'; checkedAt: number };

export type MonitorState = { failures: number; alerted: boolean };

export type MonitorEvent = 'down' | 'recovered' | 'cleared' | null;

export const idleMonitor: MonitorState = { failures: 0, alerted: false };

type Record_ = Record<string, unknown>;

function record(value: unknown): Record_ | null {
  return typeof value === 'object' && value !== null
    ? (value as Record_)
    : null;
}

function readCounts(value: unknown): Counts | null {
  const body = record(value);
  if (
    !body ||
    typeof body.accepted !== 'number' ||
    typeof body.rejected !== 'number'
  )
    return null;

  return {
    accepted: body.accepted,
    rejected: body.rejected,
    lastAcceptedAt:
      typeof body.lastAcceptedAt === 'number' ? body.lastAcceptedAt : null,
  };
}

function readHealth(body: Record_ | null): CollectorHealth | null {
  const logs = readCounts(body?.logs);
  const metrics = readCounts(body?.metrics);
  if (
    !body ||
    !logs ||
    !metrics ||
    typeof body.uptimeSeconds !== 'number' ||
    typeof body.databaseFailures !== 'number'
  )
    return null;

  return {
    uptimeSeconds: body.uptimeSeconds,
    logs,
    metrics,
    databaseFailures: body.databaseFailures,
  };
}

export function down(checkedAt: number, reason: string): CollectorSnapshot {
  return { status: 'down', checkedAt, reason };
}

// Boundary: turns the collector's own /health response into a snapshot.
export function snapshotFromHealth(
  value: unknown,
  checkedAt: number,
): CollectorSnapshot {
  const body = record(value);
  const health = body?.ok === true ? readHealth(body) : null;
  return health
    ? { status: 'up', checkedAt, ...health }
    : down(checkedAt, 'unexpected /health response');
}

// Boundary: turns the Explorer API response into a snapshot.
export function parseSnapshot(value: unknown): CollectorSnapshot {
  const body = record(value);
  const checkedAt =
    typeof body?.checkedAt === 'number' ? body.checkedAt : Date.now();

  if (body?.status === 'disabled') return { status: 'disabled', checkedAt };

  if (body?.status === 'up') {
    const health = readHealth(body);
    if (health) return { status: 'up', checkedAt, ...health };
  }

  const reason =
    typeof body?.reason === 'string' ? body.reason : 'invalid monitor response';
  return down(checkedAt, reason);
}

// Counts consecutive failed checks. Alerts once per outage, when the count reaches the threshold.
// A healthy or disabled check clears the outage; "recovered" means it was alerted and is healthy again.
export function advance(
  state: MonitorState,
  snapshot: CollectorSnapshot,
): { state: MonitorState; event: MonitorEvent } {
  if (snapshot.status === 'down') {
    const failures = state.failures + 1;
    const reached = failures >= CONSECUTIVE_FAILURES_BEFORE_ALERT;
    return {
      state: { failures, alerted: state.alerted || reached },
      event: reached && !state.alerted ? 'down' : null,
    };
  }

  const event = state.alerted
    ? snapshot.status === 'up'
      ? 'recovered'
      : 'cleared'
    : null;
  return { state: idleMonitor, event };
}
