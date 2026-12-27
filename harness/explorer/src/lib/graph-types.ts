export const graphNodeTypes = [
  'rule',
  'skill',
  'instruction',
  'handler',
  'dispatcher',
  'module',
  'event',
  'runtime',
  'settings',
  'resource',
  'external',
  'memory',
  'agent',
  'command',
] as const;

export type GraphNodeType = (typeof graphNodeTypes)[number];

export const graphEdgeTypes = [
  'references',
  'includes',
  'imports',
  'registers',
  'triggers',
  'available',
  'loads',
  'preloads',
  'dispatches',
  'bundles',
] as const;

export type GraphEdgeType = (typeof graphEdgeTypes)[number];

export type GraphNode = {
  id: string;
  label: string;
  type: GraphNodeType;
  bytes?: number;
  tokens?: number;
  hash?: string;
  metadata?: Record<string, unknown>;
};

export type GraphEdge = {
  id: string;
  source: string;
  target: string;
  type: GraphEdgeType;
  condition?: string;
  line?: number;
  evidence: string;
};

export type GraphDiagnostic = { file: string; message: string };

export type Graph = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  diagnostics: GraphDiagnostic[];
};
