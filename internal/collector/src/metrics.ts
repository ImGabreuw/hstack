import { list, obj, str } from '@hstack/utils/telemetry';
import type { SourceRecord } from '@hstack/storage/source';
import { dropAccountAttributes } from './account.ts';

export type NormalizedMetrics = {
  source: SourceRecord[];
  rejectedDataPoints: number;
};

// OTLP AggregationTemporality: 1 = DELTA, 2 = CUMULATIVE. Only delta is accepted, so replays and resets never double count.
const DELTA = 1;

function nanosToMs(value: unknown): number | null {
  const ms = Math.floor(Number(value) / 1e6);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

function valueOf(point: Record<string, unknown>): number | null {
  const raw = point.asDouble ?? point.asInt;
  const value =
    typeof raw === 'string' || typeof raw === 'number' ? Number(raw) : NaN;
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function sourceOf(
  name: string,
  resourceJson: string,
  sum: Record<string, unknown>,
  now: number,
): { source: SourceRecord[]; rejected: number } {
  const dataPoints = list(sum.dataPoints).map(obj);

  if (sum.aggregationTemporality !== DELTA)
    return { source: [], rejected: dataPoints.length };

  let rejected = 0;
  const source: SourceRecord[] = [];
  for (const dataPoint of dataPoints) {
    const start = nanosToMs(dataPoint.startTimeUnixNano);
    const end = nanosToMs(dataPoint.timeUnixNano) ?? now;
    const value = valueOf(dataPoint);
    if (start === null || value === null || end < start) {
      rejected += 1;
      continue;
    }
    const session = list(dataPoint.attributes)
      .map(obj)
      .find((entry) => entry.key === 'session.id');
    source.push({
      signal: 'metric',
      name,
      session: str(obj(session?.value).stringValue),
      occurredAt: end,
      resource: resourceJson,
      payload: JSON.stringify({
        name,
        aggregationTemporality: DELTA,
        dataPoint: {
          ...dataPoint,
          attributes: dropAccountAttributes(dataPoint.attributes),
        },
      }),
    });
  }
  return { source, rejected };
}

// Metrics the derivation uses. Anything else is ignored, not stored.
const storedMetrics: ReadonlySet<string> = new Set([
  'claude_code.token.usage',
  'claude_code.session.count',
  'claude_code.active_time.total',
]);

export function normalizeMetrics(
  envelope: unknown,
  now = Date.now(),
): NormalizedMetrics {
  let rejectedDataPoints = 0;
  const source: SourceRecord[] = [];

  for (const resourceMetric of list(obj(envelope).resourceMetrics)) {
    const resourceJson = JSON.stringify(
      dropAccountAttributes(obj(obj(resourceMetric).resource).attributes),
    );
    for (const scopeMetric of list(obj(resourceMetric).scopeMetrics)) {
      for (const metricValue of list(obj(scopeMetric).metrics)) {
        const metric = obj(metricValue);
        const name = str(metric.name);
        if (!name || !storedMetrics.has(name)) continue;
        if (!metric.sum) {
          rejectedDataPoints += 1;
          continue;
        }
        const result = sourceOf(name, resourceJson, obj(metric.sum), now);
        rejectedDataPoints += result.rejected;
        source.push(...result.source);
      }
    }
  }

  return { source, rejectedDataPoints };
}
