'use client';

import Link from 'next/link';
import { parseGraph } from '../../types.ts';
import { graphViews, type GraphViewId } from '../../lib/graph-model.ts';
import { cn } from '../../lib/utils.ts';
import { GraphView } from './graph-view.tsx';
import {
  resourceData,
  resourceMessage,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import { useExplorer } from '../shell/explorer-context.tsx';
import { useUsage } from '../usage/use-usage.ts';

// The graph shows component observations for the default range. Filters belong to the Usage, Sessions and Diagnostics pages.
const graphFilters = { days: '30', project: '' } as const;

function ViewSwitch({ current }: { current: GraphViewId }) {
  return (
    <nav
      aria-label="Point of view"
      className="flex gap-1 rounded-lg bg-secondary p-1"
    >
      {Object.entries(graphViews).map(([id, { label }]) => (
        <Link
          aria-current={id === current ? 'page' : undefined}
          className={cn(
            'rounded-md px-3 py-1 text-sm',
            id === current
              ? 'bg-background font-medium shadow-xs'
              : 'text-muted-foreground hover:text-foreground',
          )}
          href={`/?view=${id}`}
          key={id}
        >
          {label}
        </Link>
      ))}
    </nav>
  );
}

export function GraphScreen({ view }: { view: GraphViewId }) {
  const { refreshKey } = useExplorer();
  const graphState = usePollingResource(
    '/api/graph',
    15_000,
    parseGraph,
    refreshKey,
    'Graph unavailable',
  );
  const { usage } = useUsage(graphFilters);
  const graph = resourceData(graphState);

  if (graph) {
    return (
      // 61px is the shell header: the graph fills the rest of the window.
      <div className="flex h-[calc(100dvh-61px)] min-h-100 flex-col">
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-3 py-2">
          <h2 className="text-base font-semibold">Dependency graph</h2>
          <ViewSwitch current={view} />
          {graphState.status === 'stale' && (
            <p aria-live="polite" className="text-sm text-amber-600">
              Showing the previous graph. {resourceMessage(graphState)}
            </p>
          )}
        </div>
        <GraphView graph={graph} key={view} usage={usage} view={view} />
      </div>
    );
  }

  if (graphState.status === 'error')
    return (
      <p className="p-6 text-destructive" role="alert">
        {graphState.message}
      </p>
    );

  return (
    <p className="p-6 text-muted-foreground" role="status">
      Loading graph…
    </p>
  );
}
