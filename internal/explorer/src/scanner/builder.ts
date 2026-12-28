import type {
  Graph,
  GraphDiagnostic,
  GraphEdge,
  GraphNode,
  GraphNodeType,
} from '../lib/graph-types.ts';
import { hash } from './text.ts';

type EdgeInput = Omit<GraphEdge, 'id' | 'evidence' | 'condition' | 'line'> & {
  condition?: string | undefined;
  line?: number | undefined;
  /** File that proves the relation. Defaults to the source. */
  evidence?: string;
};

/** Accumulates the graph. Edges are deduplicated by content. */
export class GraphBuilder {
  readonly #nodes = new Map<string, GraphNode>();
  readonly #edges = new Map<string, GraphEdge>();
  readonly #diagnostics: GraphDiagnostic[] = [];

  addNode(node: GraphNode): void {
    this.#nodes.set(node.id, node);
  }

  /** A node with no file behind it, such as a hook event. Returns its id. */
  addVirtualNode(id: string, label: string, type: GraphNodeType): string {
    if (!this.#nodes.has(id)) this.addNode({ id, label, type });

    return id;
  }

  node(id: string): GraphNode | undefined {
    return this.#nodes.get(id);
  }

  addEdge({ source, target, type, condition, line, evidence }: EdgeInput) {
    const proof = evidence ?? source;
    const id = hash(
      JSON.stringify([source, target, type, condition, line, proof]),
    );
    const edge: GraphEdge = { id, source, target, type, evidence: proof };
    if (condition !== undefined) edge.condition = condition;
    if (line !== undefined) edge.line = line;
    this.#edges.set(id, edge);
  }

  report(file: string, message: string): void {
    this.#diagnostics.push({ file, message });
  }

  build(): Graph {
    return {
      nodes: [...this.#nodes.values()],
      edges: [...this.#edges.values()],
      diagnostics: this.#diagnostics,
    };
  }
}
