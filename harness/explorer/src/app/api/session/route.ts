import { config } from '@harness/utils/config';
import { isLocalRequest } from '../../../request.ts';
import { SqliteUsageRepository } from '@harness/storage/node';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const repository = new SqliteUsageRepository(config().stateDir);
const sessionIdPattern = /^[A-Za-z0-9-]{1,100}$/;

export function GET(request: Request): Response {
  if (!isLocalRequest(request)) return new Response(null, { status: 403 });

  const id = new URL(request.url).searchParams.get('id') ?? '';
  if (!sessionIdPattern.test(id))
    return Response.json({ error: 'Invalid session id' }, { status: 400 });

  try {
    const session = repository.readSession(id);
    if (!session)
      return Response.json({ error: 'Session not found' }, { status: 404 });

    return Response.json(session);
  } catch {
    return Response.json({ error: 'Telemetry unavailable' }, { status: 503 });
  }
}
