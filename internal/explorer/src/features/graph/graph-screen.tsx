'use client';

import { parseGraph } from '../../types.ts';
import { GraphView } from './graph-view.tsx';
import {
  resourceData,
  resourceMessage,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import { useExplorer } from '../shell/explorer-context.tsx';
import { pageTitleClass } from '../shared/page.tsx';
import { useUsage } from '../usage/use-usage.ts';

// The graph shows component observations for the default range. Filters belong to the Usage, Sessions and Diagnostics pages.
const graphFilters = { days: '30', project: '' } as const;

export function GraphScreen() {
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
        <div className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3 lg:px-6">
          <h2 className={`mr-auto ${pageTitleClass}`}>Graph</h2>
          {graphState.status === 'stale' && (
            <p aria-live="polite" className="text-sm text-chart-3">
              Showing the previous graph. {resourceMessage(graphState)}
            </p>
          )}
        </div>
        <GraphView graph={graph} usage={usage} />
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
