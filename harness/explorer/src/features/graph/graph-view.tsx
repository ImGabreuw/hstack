import { useMemo, useState } from 'react';
import type { Usage } from '@harness/contracts/usage';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import {
  componentObservations,
  defaultFilters,
  degrees,
  disambiguateLabels,
  filterGraph,
  viewGraph,
  type GraphViewId,
} from '../../lib/graph-model.ts';
import type { Graph, GraphNode } from '../../lib/graph-types.ts';
import { GraphCanvas } from './graph-canvas.tsx';
import { GraphInspector } from './graph-inspector.tsx';
import { GraphPanel } from './graph-panel.tsx';
import { GraphSearch } from './graph-search.tsx';
import { nodeColors } from './node-styles.tsx';
import { defaultSettings, type Settings } from './settings.ts';

type Panel = 'none' | 'settings';
type Details = { selected: string | null; open: boolean };

const closed: Details = { selected: null, open: false };

function radius(
  settings: Settings,
  links: number,
  tokens: number,
  observations: number,
): number {
  const value = {
    links: 1.8 * Math.sqrt(links),
    tokens: Math.sqrt(tokens) / 4,
    observations: 1.5 * Math.sqrt(observations),
  }[settings.sizeBy];

  return (4 + Math.min(value, 18)) * settings.nodeSize;
}

export function GraphView({
  graph: scanned,
  usage,
  view,
}: {
  graph: Graph;
  usage: Usage | null;
  view: GraphViewId;
}) {
  const [filters, setFilters] = useState(() => defaultFilters(view));
  const [settings, setSettings] = useState(defaultSettings);
  const [panel, setPanel] = useState<Panel>('none');
  const [details, setDetails] = useState<Details>(closed);

  // Usage rows match the reported file name, so count before relabelling.
  const observations = useMemo(
    () => componentObservations(scanned, usage),
    [scanned, usage],
  );
  const graph = useMemo(
    () => viewGraph(disambiguateLabels(scanned), view),
    [scanned, view],
  );
  const visible = useMemo(() => filterGraph(graph, filters), [graph, filters]);
  const nodes = useMemo(() => {
    const links = degrees(visible.edges);

    return visible.nodes.map((node) => ({
      id: node.id,
      label: node.label.replace(/\.(md|ts)$/, ''),
      color: nodeColors[node.type],
      radius: radius(
        settings,
        links.get(node.id) ?? 0,
        node.tokens ?? 0,
        observations.get(node.id) ?? 0,
      ),
      hollow: node.id.startsWith('missing:'),
    }));
  }, [visible, settings, observations]);
  const links = useMemo(
    () => visible.edges.map(({ source, target }) => ({ source, target })),
    [visible.edges],
  );

  const select = (id: string | null) =>
    setDetails({ selected: id, open: id !== null });

  function focus(id: string) {
    select(id);
    setFilters({ ...filters, focus: id });
  }

  /** Selects from a list; a node that is filtered out opens as a local graph. */
  function open(node: GraphNode) {
    if (filters.focus === null && visible.nodes.some((n) => n.id === node.id))
      return select(node.id);

    focus(node.id);
  }

  const focused = graph.nodes.find((node) => node.id === filters.focus);
  const memories = graph.nodes.filter((node) => node.type === 'memory').length;

  return (
    <div
      className="relative min-h-0 flex-1 overflow-hidden"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;

        if (details.open) setDetails(closed);
        else if (panel !== 'none') setPanel('none');
        else setFilters({ ...filters, focus: null });
      }}
    >
      <GraphCanvas
        fitKey={`${filters.focus}:${filters.depth}`}
        links={links}
        nodes={nodes}
        onFocus={focus}
        onSelect={select}
        selected={details.selected}
        settings={settings}
      />

      <div className="pointer-events-none absolute left-3 top-3 flex max-h-[calc(100%-4.5rem)] w-64 max-w-[calc(100%-1.5rem)] flex-col gap-2 *:pointer-events-auto">
        <GraphSearch nodes={graph.nodes} onPick={open} />
        <div className="flex gap-2">
          <Button
            aria-expanded={panel === 'settings'}
            onClick={() => setPanel(panel === 'settings' ? 'none' : 'settings')}
            size="sm"
            type="button"
            variant="outline"
          >
            Graph settings
          </Button>
          <Button
            aria-pressed={details.open && !details.selected}
            onClick={() =>
              setDetails(
                details.open && !details.selected
                  ? closed
                  : { selected: null, open: true },
              )
            }
            size="sm"
            type="button"
            variant="outline"
          >
            Overview
          </Button>
        </div>
        {panel === 'settings' && (
          <div className="min-h-0 overflow-auto">
            <GraphPanel
              filters={filters}
              nodes={graph.nodes}
              onFilters={setFilters}
              onSettings={setSettings}
              settings={settings}
            />
          </div>
        )}
        {focused && (
          <div className="flex flex-col gap-2 rounded-lg border border-border bg-popover/95 p-3 text-xs shadow-md">
            <p className="wrap-break-word">
              Local graph of <strong>{focused.label}</strong>
            </p>
            <label className="flex items-center gap-2">
              Depth {filters.depth}
              <input
                className="min-w-0 grow accent-primary"
                max={4}
                min={1}
                onChange={(event) =>
                  setFilters({
                    ...filters,
                    depth: Number(event.target.value),
                  })
                }
                type="range"
                value={filters.depth}
              />
            </label>
            <Button
              onClick={() => setFilters({ ...filters, focus: null })}
              size="xs"
              type="button"
              variant="outline"
            >
              <Icon name="close" />
              Back to the full graph
            </Button>
          </div>
        )}
      </div>

      <p
        aria-live="polite"
        className="pointer-events-none absolute bottom-3 right-3 text-xs tabular-nums text-muted-foreground"
        data-testid="graph-count"
      >
        {view === 'knowledge' && memories === 0 && 'No memory notes yet · '}
        {visible.nodes.length} nodes · {visible.edges.length} links
      </p>

      {details.open && (
        <GraphInspector
          graph={graph}
          observations={observations}
          onClose={() => setDetails(closed)}
          onFocus={focus}
          onOpen={open}
          selected={details.selected}
        />
      )}
    </div>
  );
}
