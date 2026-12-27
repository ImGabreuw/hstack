import { config } from '@harness/utils/config';
import { isLocalRequest } from '../../../request.ts';
import { SqliteUsageRepository } from '@harness/storage/node';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const repository = new SqliteUsageRepository(config().stateDir);

export function GET(request: Request): Response {
  if (!isLocalRequest(request)) return new Response(null, { status: 403 });

  const url = new URL(request.url);
  const requestedDays = Number(url.searchParams.get('days')) || 30;

  try {
    const usage = repository.read({
      days: Math.max(1, Math.min(3650, requestedDays)),
      project: url.searchParams.get('project'),
      session: url.searchParams.get('session'),
    });
    return Response.json(usage);
  } catch {
    return Response.json({ error: 'Telemetry unavailable' }, { status: 503 });
  }
}
