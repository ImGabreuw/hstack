import { resolve } from 'node:path';
import { scan } from '../../../scanner/index.ts';
import type { Graph } from '../../../lib/graph-types.ts';
import { isLocalRequest } from '../../../request.ts';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

const root = resolve(
  // Next.js runs with harness/explorer as its working directory.
  process.env.HARNESS_GRAPH_ROOT ?? resolve(process.cwd(), '../..'),
);

export function GET(request: Request): Response {
  if (!isLocalRequest(request)) return new Response(null, { status: 403 });

  try {
    const allowExternalSymlinks =
      process.env.HARNESS_EXPLORER_ALLOW_EXTERNAL_SYMLINKS === '1';
    const graph: Graph = scan(root, { allowExternalSymlinks });
    return Response.json(graph);
  } catch {
    return Response.json(
      { error: 'Cannot scan configured root' },
      { status: 500 },
    );
  }
}
