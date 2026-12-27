import { identity, list, obj, str } from '@harness/utils/telemetry';
import type { MetricPoint } from '@harness/contracts/telemetry';

export type NormalizedMetrics = {
  points: MetricPoint[];
  rejectedDataPoints: number;
};

// Metrics the Explorer uses. Anything else is ignored, not stored.
const storedMetrics: ReadonlySet<string> = new Set([
  'claude_code.token.usage',
  'claude_code.session.count',
  'claude_code.active_time.total',
]);

// OTLP AggregationTemporality: 1 = DELTA, 2 = CUMULATIVE. Only delta is accepted, so replays and resets never double count.
const DELTA = 1;

// Only these attributes are read from a data point. Account, email and organization attributes are never read.
const dimensionKeys = [
  'type',
  'session.id',
  'model',
  'query_source',
  'effort',
  'app.version',
] as const;

function attributesOf(point: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    list(point.attributes).flatMap((entry) => {
      const pair = obj(entry);
      const key = str(pair.key);
      if (!key || !(dimensionKeys as readonly string[]).includes(key))
        return [];
      const value = obj(pair.value);
      return [
        [
          key,
          value.stringValue ??
            value.intValue ??
            value.doubleValue ??
            value.boolValue,
        ],
      ];
    }),
  );
}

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

function pointsOf(name: string, sum: Record<string, unknown>, now: number) {
  const dataPoints = list(sum.dataPoints).map(obj);

  if (sum.aggregationTemporality !== DELTA)
    return { points: [], rejected: dataPoints.length };

  let rejected = 0;
  const points: MetricPoint[] = [];
  for (const dataPoint of dataPoints) {
    const start = nanosToMs(dataPoint.startTimeUnixNano);
    const end = nanosToMs(dataPoint.timeUnixNano) ?? now;
    const value = valueOf(dataPoint);
    if (start === null || value === null || end < start) {
      rejected += 1;
      continue;
    }
    const attributes = attributesOf(dataPoint);
    points.push({
      id: identity(
        'metric',
        name,
        dimensionKeys.map((key) => attributes[key] ?? null),
        start,
        end,
      ),
      metric: name,
      dimension: str(attributes.type),
      session: str(attributes['session.id']),
      model: str(attributes.model),
      query: str(attributes.query_source),
      effort: str(attributes.effort),
      appVersion: str(attributes['app.version']),
      start,
      end,
      value,
    });
  }
  return { points, rejected };
}

export function normalizeMetrics(
  envelope: unknown,
  now = Date.now(),
): NormalizedMetrics {
  let rejectedDataPoints = 0;
  const points: MetricPoint[] = [];

  for (const resourceMetric of list(obj(envelope).resourceMetrics)) {
    for (const scopeMetric of list(obj(resourceMetric).scopeMetrics)) {
      for (const metricValue of list(obj(scopeMetric).metrics)) {
        const metric = obj(metricValue);
        const name = str(metric.name);
        if (!name || !storedMetrics.has(name)) continue;
        if (!metric.sum) {
          rejectedDataPoints += 1;
          continue;
        }
        const result = pointsOf(name, obj(metric.sum), now);
        rejectedDataPoints += result.rejected;
        points.push(...result.points);
      }
    }
  }

  return { points, rejectedDataPoints };
}
