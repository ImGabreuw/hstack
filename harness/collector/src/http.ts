import type { Store } from '@harness/storage/bun';
import { writeBatch, writeMetricPoints } from '@harness/storage/telemetry';
import { normalize, parseEnvelope } from './normalize.ts';
import { normalizeMetrics } from './metrics.ts';

type JsonBodyResult = { ok: true; value: unknown } | { ok: false };

type SignalHealth = {
  accepted: number;
  rejected: number;
  lastAcceptedAt: number | null;
};

const localHosts = new Set(['127.0.0.1', 'localhost']);
const signalPaths = new Set(['/v1/logs', '/v1/metrics']);

// Process-local counters only. Health output never includes session content.
export function createFetchHandler(store: Store, startedAt = Date.now()) {
  const health = {
    logs: { accepted: 0, rejected: 0, lastAcceptedAt: null } as SignalHealth,
    metrics: { accepted: 0, rejected: 0, lastAcceptedAt: null } as SignalHealth,
    databaseFailures: 0,
  };

  function validateRequest(request: Request): Response | undefined {
    const url = new URL(request.url);

    if (!localHosts.has(url.hostname) || request.headers.has('origin')) {
      return new Response(null, { status: 403 });
    }

    if (url.pathname === '/health' && request.method === 'GET') {
      return undefined;
    }

    if (!signalPaths.has(url.pathname) || request.method !== 'POST') {
      return new Response(null, { status: 404 });
    }

    if (!request.headers.get('content-type')?.startsWith('application/json')) {
      return new Response(null, { status: 415 });
    }

    const contentEncoding = request.headers.get('content-encoding');
    if (contentEncoding && contentEncoding !== 'identity') {
      return new Response(null, { status: 415 });
    }
  }

  async function readJsonBody(request: Request): Promise<JsonBodyResult> {
    try {
      const value: unknown = await request.json();
      return { ok: true, value };
    } catch {
      return { ok: false };
    }
  }

  function record(
    signal: SignalHealth,
    accepted: number,
    rejected: number,
    now: number,
  ) {
    signal.accepted += accepted;
    signal.rejected += rejected;
    if (accepted > 0) signal.lastAcceptedAt = now;
  }

  function handleLogs(value: unknown, now: number): Response {
    const envelope = parseEnvelope(value);
    if (!envelope) return new Response(null, { status: 400 });

    const batch = normalize(envelope, now);
    try {
      writeBatch(store, batch.requests, batch.events);
    } catch {
      health.databaseFailures += 1;
      return new Response(null, {
        status: 503,
        headers: { 'Retry-After': '1' },
      });
    }
    record(
      health.logs,
      batch.requests.length + batch.events.length,
      batch.rejected,
      now,
    );
    if (batch.rejected === 0) return Response.json({});
    return Response.json({
      partialSuccess: {
        rejectedLogRecords: String(batch.rejected),
        errorMessage: 'Missing session or event name',
      },
    });
  }

  function handleMetrics(value: unknown, now: number): Response {
    const batch = normalizeMetrics(value, now);
    try {
      writeMetricPoints(store, batch.points, now);
    } catch {
      health.databaseFailures += 1;
      return new Response(null, {
        status: 503,
        headers: { 'Retry-After': '1' },
      });
    }
    record(health.metrics, batch.points.length, batch.rejectedDataPoints, now);
    if (batch.rejectedDataPoints === 0) return Response.json({});
    return Response.json({
      partialSuccess: {
        rejectedDataPoints: String(batch.rejectedDataPoints),
        errorMessage: 'Only delta sums of allowlisted metrics are accepted',
      },
    });
  }

  return async function fetch(request: Request): Promise<Response> {
    const validationResponse = validateRequest(request);
    if (validationResponse) return validationResponse;

    const url = new URL(request.url);
    if (url.pathname === '/health') {
      return Response.json({
        ok: true,
        uptimeSeconds: Math.floor((Date.now() - startedAt) / 1000),
        logs: health.logs,
        metrics: health.metrics,
        databaseFailures: health.databaseFailures,
      });
    }

    const body = await readJsonBody(request);
    if (!body.ok) return new Response(null, { status: 400 });

    const now = Date.now();
    return url.pathname === '/v1/metrics'
      ? handleMetrics(body.value, now)
      : handleLogs(body.value, now);
  };
}
