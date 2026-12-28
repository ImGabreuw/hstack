import { basename, dirname, extname } from 'node:path';
import type { GraphNode, GraphNodeType } from '../lib/graph-types.ts';
import type { SourceFile } from './files.ts';
import { estimateTokens, hash } from './text.ts';

type Classification = {
  type: GraphNodeType;
  matches: (id: string) => boolean;
};

// First match wins. Add a node type by adding a row.
const classifications: readonly Classification[] = [
  {
    type: 'settings',
    matches: (id) => id === 'settings.json' || id === 'hooks/hooks.json',
  },
  { type: 'instruction', matches: (id) => id === 'CLAUDE.md' },
  { type: 'memory', matches: (id) => /^projects\/[^/]+\/memory\//.test(id) },
  { type: 'rule', matches: (id) => id.startsWith('rules/') },
  {
    type: 'skill',
    matches: (id) => id.startsWith('skills/') && basename(id) === 'SKILL.md',
  },
  { type: 'agent', matches: (id) => id.startsWith('agents/') },
  { type: 'command', matches: (id) => id.startsWith('commands/') },
  {
    type: 'dispatcher',
    matches: (id) =>
      id.includes('/hooks/') && basename(id).startsWith('dispatch-'),
  },
  { type: 'handler', matches: (id) => id.includes('/hooks/') },
  { type: 'module', matches: (id) => id.startsWith('internal/scripts/') },
];

export function classify(id: string): GraphNodeType {
  return classifications.find((entry) => entry.matches(id))?.type ?? 'resource';
}

function label(id: string, type: GraphNodeType): string {
  if (type === 'skill') return basename(dirname(id));
  // Every project has a MEMORY.md index, so it is named after its project.
  if (type === 'memory' && basename(id) === 'MEMORY.md')
    return `MEMORY ${id.split('/')[1]}`;

  return basename(id);
}

export function fileNode({ id, source, bytes }: SourceFile): GraphNode {
  const type = classify(id);
  const node: GraphNode = {
    id,
    label: label(id, type),
    type,
    bytes,
    hash: hash(source),
  };
  if (extname(id) === '.md') node.tokens = estimateTokens(source);

  return node;
}
