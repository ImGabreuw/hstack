import type { Graph, GraphDiagnostic } from '../lib/graph-types.ts';
import type { ScanOptions } from './options.ts';

/** A finding derived from the finished graph. */
export type Analysis = (
  graph: Graph,
  options: ScanOptions,
) => GraphDiagnostic[];

const largeRules: Analysis = ({ nodes }, { largeRuleTokens }) =>
  nodes
    .filter(
      (node) => node.type === 'rule' && (node.tokens ?? 0) > largeRuleTokens,
    )
    .map((node) => ({
      file: node.id,
      message: `Large instruction (estimated > ${largeRuleTokens} tokens)`,
    }));

const referenceCycles: Analysis = ({ edges }) => {
  const adjacency = new Map<string, string[]>();
  for (const { type, source, target } of edges) {
    if (type !== 'references' && type !== 'includes') continue;

    const targets = adjacency.get(source);
    if (targets) targets.push(target);
    else adjacency.set(source, [target]);
  }

  const visiting = new Set<string>();
  const visited = new Set<string>();
  const inCycle = new Set<string>();
  function visit(id: string) {
    if (visiting.has(id)) return void inCycle.add(id);
    if (visited.has(id)) return;

    visiting.add(id);
    for (const next of adjacency.get(id) ?? []) visit(next);
    visiting.delete(id);
    visited.add(id);
  }
  for (const id of adjacency.keys()) visit(id);

  return [...inCycle].map((file) => ({
    file,
    message: 'Reference cycle detected (review if unintended)',
  }));
};

export const analyses: readonly Analysis[] = [largeRules, referenceCycles];
