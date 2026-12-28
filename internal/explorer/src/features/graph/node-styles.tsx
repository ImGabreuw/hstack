import type { GraphNodeType } from '../../lib/graph-types.ts';

// Hex rather than classes: the canvas and the DOM legend share one value.
export const nodeColors: Record<GraphNodeType, string> = {
  instruction: '#0ea5e9',
  rule: '#3b82f6',
  command: '#06b6d4',
  skill: '#8b5cf6',
  agent: '#ec4899',
  memory: '#f59e0b',
  settings: '#64748b',
  event: '#f97316',
  dispatcher: '#0d9488',
  handler: '#10b981',
  module: '#94a3b8',
  resource: '#a8a29e',
  runtime: '#f97316',
  external: '#f43f5e',
};

export function TypeDot({ type }: { type: GraphNodeType }) {
  return (
    <span
      className="size-2 shrink-0 rounded-full"
      style={{ backgroundColor: nodeColors[type] }}
    />
  );
}
