import type {
  Graph,
  GraphEdge,
  GraphEdgeType,
  GraphNode,
  GraphNodeType,
} from './graph-types.ts';
import type { Usage } from '@harness/contracts/usage';
import { rowText } from '../types.ts';

export type GraphViewId = 'knowledge' | 'automations';

type ViewDefinition = {
  label: string;
  edgeTypes: readonly GraphEdgeType[];
  owns: (node: GraphNode) => boolean;
  showOrphans: boolean;
};

export const graphViews: Record<GraphViewId, ViewDefinition> = {
  knowledge: {
    label: 'Knowledge',
    edgeTypes: ['references', 'includes', 'preloads', 'bundles'],
    owns: ({ id, type }) =>
      ['instruction', 'rule', 'skill', 'agent', 'command', 'memory'].includes(
        type,
      ) ||
      (type === 'resource' && id.endsWith('.md') && !id.startsWith('harness/')),
    // Most notes stand alone, so hiding them would hide the knowledge base.
    showOrphans: true,
  },
  automations: {
    label: 'Automations',
    edgeTypes: ['registers', 'triggers', 'dispatches', 'imports'],
    owns: ({ type }) =>
      ['settings', 'event', 'dispatcher', 'handler', 'module'].includes(type),
    showOrphans: false,
  },
};

export function parseViewId(value: unknown): GraphViewId {
  return value === 'automations' ? 'automations' : 'knowledge';
}

/**
 * The part of the graph one view is about. It also takes in hooks that point
 * outside the scope and the skills or agents that register their own hooks.
 */
export function viewGraph(graph: Graph, view: GraphViewId): Graph {
  const { edgeTypes, owns } = graphViews[view];
  const relevant = graph.edges.filter((edge) => edgeTypes.includes(edge.type));
  const byId = new Map(graph.nodes.map((node) => [node.id, node]));
  const included = new Set(graph.nodes.filter(owns).map((node) => node.id));
  for (const { source, target, type } of relevant) {
    if (type === 'registers') included.add(source);
    if (included.has(source) && byId.get(target)?.type === 'external')
      included.add(target);
  }
  // Events come before their triggers in the edge list, so one pass is enough.

  return {
    nodes: graph.nodes.filter((node) => included.has(node.id)),
    edges: relevant.filter(
      (edge) => included.has(edge.source) && included.has(edge.target),
    ),
    diagnostics: graph.diagnostics.filter(({ file }) => included.has(file)),
  };
}

export type GraphFilters = {
  hiddenTypes: ReadonlySet<GraphNodeType>;
  orphans: boolean;
  /** Node whose neighbourhood is shown alone, as in Obsidian's local graph. */
  focus: string | null;
  depth: number;
};

export function defaultFilters(view: GraphViewId): GraphFilters {
  return {
    hiddenTypes: new Set(),
    orphans: graphViews[view].showOrphans,
    focus: null,
    depth: 1,
  };
}

export function neighbourhood(
  edges: readonly Pick<GraphEdge, 'source' | 'target'>[],
  id: string,
  depth = 1,
): Set<string> {
  const ids = new Set([id]);
  for (let level = 0; level < depth; level += 1) {
    const frontier = new Set(ids);
    for (const { source, target } of edges) {
      if (frontier.has(source)) ids.add(target);
      if (frontier.has(target)) ids.add(source);
    }
  }

  return ids;
}

export function filterGraph(
  graph: Graph,
  { hiddenTypes, orphans, focus, depth }: GraphFilters,
): Pick<Graph, 'nodes' | 'edges'> {
  // The focused node stays visible even when its type is hidden.
  const nodes = graph.nodes.filter(
    (node) => !hiddenTypes.has(node.type) || node.id === focus,
  );
  const ids = new Set(nodes.map((node) => node.id));
  const unique = new Map<string, GraphEdge>();
  for (const edge of graph.edges) {
    const { source, target } = edge;
    if (source === target || !ids.has(source) || !ids.has(target)) continue;

    const key = JSON.stringify([source, target]);
    if (!unique.has(key)) unique.set(key, edge);
  }
  const edges = [...unique.values()];

  if (focus && ids.has(focus)) {
    const near = neighbourhood(edges, focus, depth);
    return {
      nodes: nodes.filter((node) => near.has(node.id)),
      edges: edges.filter((e) => near.has(e.source) && near.has(e.target)),
    };
  }
  if (orphans) return { nodes, edges };

  const linked = new Set(edges.flatMap((e) => [e.source, e.target]));

  return { nodes: nodes.filter((node) => linked.has(node.id)), edges };
}

export function degrees(
  edges: readonly Pick<GraphEdge, 'source' | 'target'>[],
): Map<string, number> {
  const degree = new Map<string, number>();
  for (const { source, target } of edges)
    for (const id of [source, target])
      degree.set(id, (degree.get(id) ?? 0) + 1);

  return degree;
}

/** Files that share a name, such as `events.ts`, are told apart by directory. */
export function disambiguateLabels(graph: Graph): Graph {
  const uses = new Map<string, number>();
  for (const { label } of graph.nodes)
    uses.set(label, (uses.get(label) ?? 0) + 1);

  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      const parent = node.id.split('/').at(-2);
      if (!parent || uses.get(node.label) === 1) return node;

      return { ...node, label: `${parent}/${node.label}` };
    }),
  };
}

/** Matches on label or path. Label hits rank first. */
export function searchNodes(
  nodes: readonly GraphNode[],
  query: string,
  limit = 8,
): GraphNode[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const rank = (node: GraphNode) => {
    const label = node.label.toLowerCase();
    if (label.startsWith(needle)) return 0;
    if (label.includes(needle)) return 1;

    return node.id.toLowerCase().includes(needle) ? 2 : 3;
  };

  return nodes
    .map((node) => ({ node, score: rank(node) }))
    .filter(({ score }) => score < 3)
    .sort((a, b) => a.score - b.score || a.node.id.localeCompare(b.node.id))
    .slice(0, limit)
    .map(({ node }) => node);
}

export type Relation = { edge: GraphEdge; other: string; lines: number[] };

/**
 * Relations that cross the boundary of `ids`: one file, or every file of a group.
 * A target imported on several lines is one relation with several lines.
 */
export function relationsOf(graph: Graph, ids: ReadonlySet<string>) {
  const outgoing = new Map<string, Relation>();
  const incoming = new Map<string, Relation>();
  for (const edge of graph.edges) {
    const fromInside = ids.has(edge.source);
    if (fromInside === ids.has(edge.target)) continue;

    const side = fromInside ? outgoing : incoming;
    const other = fromInside ? edge.target : edge.source;
    const key = JSON.stringify([other, edge.type, edge.condition]);
    const relation = side.get(key) ?? { edge, other, lines: [] };
    if (edge.line !== undefined && !relation.lines.includes(edge.line))
      relation.lines.push(edge.line);
    side.set(key, relation);
  }

  return {
    outgoing: [...outgoing.values()],
    incoming: [...incoming.values()],
  };
}

export function byEdgeType(
  relations: readonly Relation[],
): [GraphEdgeType, Relation[]][] {
  const groups = new Map<GraphEdgeType, Relation[]>();
  for (const relation of relations) {
    const group = groups.get(relation.edge.type);
    if (group) group.push(relation);
    else groups.set(relation.edge.type, [relation]);
  }

  return [...groups];
}

export function mostConnected(graph: Graph, limit = 6) {
  const degree = degrees(graph.edges);

  return graph.nodes
    .filter((node) => degree.has(node.id))
    .map((node) => ({ node, count: degree.get(node.id)! }))
    .sort((a, b) => b.count - a.count || a.node.id.localeCompare(b.node.id))
    .slice(0, limit);
}

function matchesNode(
  row: Usage['components'][number],
  node: GraphNode,
): boolean {
  const component = rowText(row.component);
  if (!component) return false;

  const shortLabel = node.label.replace(/\.ts$/, '');
  return (
    component === node.id ||
    component === node.label ||
    component === shortLabel ||
    component.endsWith(`/${node.id}`)
  );
}

function countForNode(node: GraphNode, usage: Usage | null): number {
  if (!usage) return 0;

  return usage.components
    .filter((row) => matchesNode(row, node))
    .reduce((total, row) => {
      const count = Number(row.count ?? 0);
      if (!Number.isFinite(count)) return total;

      return total + count;
    }, 0);
}

export function componentObservations(
  graph: Graph,
  usage: Usage | null,
): Map<string, number> {
  return new Map(
    graph.nodes.map((node) => [node.id, countForNode(node, usage)]),
  );
}
