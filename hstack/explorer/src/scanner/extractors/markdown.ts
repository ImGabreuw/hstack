import { extname } from 'node:path';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import { parse as parseYaml } from 'yaml';
import type { GraphNode, GraphNodeType } from '../../lib/graph-types.ts';
import { asArray, asRecord, estimateTokens } from '../text.ts';
import { addHookRegistry } from './hooks.ts';
import type { ExtractContext, Extractor } from './types.ts';

type MdNode = {
  type: string;
  value?: string | null | undefined;
  url?: string | null | undefined;
  identifier?: string | null | undefined;
  children?: MdNode[] | undefined;
  position?: { start: { line: number } } | undefined;
};

const parser = unified().use(remarkParse);
const loadedByRuntime: readonly GraphNodeType[] = [
  'instruction',
  'rule',
  'skill',
  'agent',
  'command',
];
const wikilink = /\[\[([^\]|]+)(?:\|[^\]]+)?\]\]/g;
const instructionImport = /(?:^|\s)@((?:\\ |[^\s,;])+)/g;

/** Splits the YAML header from the body. `offset` keeps body line numbers true to the file. */
function splitFrontmatter(source: string) {
  const text = source.replace(/^\uFEFF/, '');
  const front = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);
  if (!front) return { header: undefined, body: text, offset: 0 };

  return {
    header: front[1] ?? '',
    body: text.slice(front[0].length),
    offset: front[0].split('\n').length - 1,
  };
}

function loadCondition(
  type: GraphNodeType,
  metadata: Record<string, unknown>,
): string | undefined {
  const parts = [
    metadata.paths ? 'paths: ' + JSON.stringify(metadata.paths) : null,
    type === 'skill' ? 'on demand' : null,
    metadata['disable-model-invocation'] === true ? 'manual only' : null,
    metadata['user-invocable'] === false ? 'model only' : null,
  ];

  return parts.filter(Boolean).join(' · ') || undefined;
}

function addRuntimeRelations(node: GraphNode, context: ExtractContext) {
  if (!loadedByRuntime.includes(node.type)) return;

  const { graph, link } = context;
  const metadata = node.metadata ?? {};
  graph.addEdge({
    source: graph.addVirtualNode('runtime:claude', 'Claude Code', 'runtime'),
    target: node.id,
    type: node.type === 'skill' ? 'available' : 'loads',
    condition: loadCondition(node.type, metadata),
  });
  if (metadata.hooks)
    addHookRegistry(
      graph,
      node.id,
      metadata.hooks,
      `while ${node.id} is active`,
    );
  if (node.type !== 'agent') return;

  for (const name of asArray(metadata.skills))
    if (typeof name === 'string')
      link({ from: node.id, raw: name, type: 'preloads', byName: true });
}

function visit(node: MdNode, onNode: (node: MdNode) => void): void {
  onNode(node);
  for (const child of node.children ?? []) visit(child, onNode);
}

function addBodyReferences(
  node: GraphNode,
  body: string,
  offset: number,
  { link }: ExtractContext,
) {
  const ast: MdNode = parser.parse(body);
  const definitions = new Map<string, string>();
  visit(ast, (md) => {
    if (md.type === 'definition' && md.identifier && md.url)
      definitions.set(md.identifier, md.url);
  });

  const from = node.id;
  const allowsImports = node.type === 'instruction' || node.type === 'rule';
  // Code spans and blocks have no children, so their text is never read.
  visit(ast, (md) => {
    const line = (md.position?.start.line ?? 1) + offset;
    const url =
      md.type === 'link'
        ? md.url
        : md.type === 'linkReference'
          ? definitions.get(md.identifier ?? '')
          : undefined;
    if (url) link({ from, raw: url, type: 'references', line });
    if (md.type !== 'text' || !md.value) return;

    for (const [, raw] of md.value.matchAll(wikilink))
      if (raw) link({ from, raw, type: 'references', line, byName: true });
    if (!allowsImports) return;

    for (const [, raw] of md.value.matchAll(instructionImport))
      if (raw)
        link({ from, raw: raw.replace(/\\ /g, ' '), type: 'includes', line });
  });
}

export const markdownExtractor: Extractor = {
  matches: (id) => extname(id) === '.md',
  extract({ id, source }, node, context) {
    const { header, body, offset } = splitFrontmatter(source);
    if (header !== undefined) {
      try {
        node.metadata = asRecord(parseYaml(header));
      } catch {
        context.graph.report(id, 'Invalid YAML frontmatter');
      }
    }
    node.tokens = estimateTokens(body);
    addRuntimeRelations(node, context);
    addBodyReferences(node, body, offset, context);
  },
};
