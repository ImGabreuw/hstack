import { expect, test } from 'bun:test';
import {
  defaultFilters,
  disambiguateLabels,
  filterGraph,
  relationsOf,
  searchNodes,
  knowledgeGraph,
} from '../src/lib/graph-model.ts';
import type {
  Graph,
  GraphEdgeType,
  GraphNodeType,
} from '../src/lib/graph-types.ts';

const node = (id: string, type: GraphNodeType = 'rule') => ({
  id,
  label: id,
  type,
});
const edge = (
  source: string,
  target: string,
  type: GraphEdgeType = 'references',
) => ({
  id: `${source}>${target}`,
  source,
  target,
  type,
  evidence: source,
});
const graph: Graph = {
  nodes: [
    node('a'),
    node('b', 'skill'),
    node('c'),
    node('lonely'),
    node('m1', 'module'),
    node('m2', 'module'),
  ],
  edges: [edge('a', 'b'), edge('b', 'c'), edge('a', 'm1'), edge('m1', 'm2')],
  diagnostics: [],
};
const ids = (view: { nodes: { id: string }[] }) =>
  view.nodes.map((n) => n.id).sort();

test('the knowledge graph keeps every file and drops only the runtime hub', () => {
  const mixed: Graph = {
    nodes: [
      node('r'),
      node('s', 'skill'),
      node('claude', 'runtime'),
      node('e', 'event'),
      node('h', 'handler'),
    ],
    edges: [
      edge('r', 's'),
      edge('claude', 'r', 'loads'),
      edge('s', 'e', 'registers'),
      edge('e', 'h', 'triggers'),
    ],
    diagnostics: [],
  };
  const view = knowledgeGraph(mixed);
  expect(ids(view)).toEqual(['e', 'h', 'r', 's']);
  expect(view.edges.map((e) => e.type).sort()).toEqual([
    'references',
    'registers',
    'triggers',
  ]);
});

test('orphans can be hidden', () => {
  const filters = { ...defaultFilters, orphans: true };
  expect(ids(filterGraph(graph, filters))).toContain('lonely');
  expect(ids(filterGraph(graph, { ...filters, orphans: false }))).not.toContain(
    'lonely',
  );
});

test('local graph follows the depth, even when the focused type is hidden', () => {
  const filters = {
    ...defaultFilters,
    focus: 'a',
    hiddenTypes: new Set<GraphNodeType>(['rule']),
  };
  expect(ids(filterGraph(graph, filters))).toEqual(['a', 'b', 'm1']);
  expect(
    ids(filterGraph(graph, { ...filters, hiddenTypes: new Set(), depth: 2 })),
  ).toEqual(['a', 'b', 'c', 'm1', 'm2']);
});

test('a target imported twice is one relation with two lines', () => {
  const twice = {
    ...graph,
    edges: [
      { ...edge('a', 'b'), line: 1 },
      { ...edge('a', 'b'), id: 'again', line: 8 },
    ],
  };
  expect(relationsOf(twice, new Set(['a'])).outgoing).toMatchObject([
    { other: 'b', lines: [1, 8] },
  ]);
});

test('search ranks label prefixes first', () => {
  const nodes = [node('x/alpha'), node('alp')];
  expect(searchNodes(nodes, 'alp').map((n) => n.id)).toEqual([
    'alp',
    'x/alpha',
  ]);
  expect(searchNodes(nodes, '  ')).toEqual([]);
});

test('repeated labels gain their directory', () => {
  const file = (id: string) => ({ ...node(id), label: id.split('/').pop()! });
  const labelled = disambiguateLabels({
    ...graph,
    nodes: [file('x/a.ts'), file('y/a.ts'), file('y/b.ts')],
  });
  expect(labelled.nodes.map((n) => n.label)).toEqual([
    'x/a.ts',
    'y/a.ts',
    'b.ts',
  ]);
});
