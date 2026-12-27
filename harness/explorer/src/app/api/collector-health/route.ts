import { config } from '@harness/utils/config';
import { isLocalRequest } from '../../../request.ts';
import {
  down,
  snapshotFromHealth,
  type CollectorSnapshot,
} from '../../../lib/collector-health.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const settings = config();
const collectorPort = Number(process.env.HARNESS_COLLECTOR_PORT ?? 4318);

async function collectorSnapshot(): Promise<CollectorSnapshot> {
  const checkedAt = Date.now();
  if (!settings.telemetryEnabled) return { status: 'disabled', checkedAt };

  try {
    const response = await fetch(`http://127.0.0.1:${collectorPort}/health`, {
      signal: AbortSignal.timeout(1_000),
    });
    if (!response.ok)
      return down(checkedAt, `/health returned HTTP ${response.status}`);

    return snapshotFromHealth(await response.json(), checkedAt);
  } catch {
    return down(checkedAt, 'collector not reachable or invalid response');
  }
}

export async function GET(request: Request): Promise<Response> {
  if (!isLocalRequest(request)) return new Response(null, { status: 403 });

  return Response.json(await collectorSnapshot());
}
