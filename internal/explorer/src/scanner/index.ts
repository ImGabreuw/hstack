import { resolve } from 'node:path';
import type { Graph } from '../lib/graph-types.ts';
import { analyses } from './analyses.ts';
import { GraphBuilder } from './builder.ts';
import { fileNode } from './classify.ts';
import { markdownExtractor } from './extractors/markdown.ts';
import { settingsExtractor } from './extractors/settings.ts';
import { typescriptExtractor } from './extractors/typescript.ts';
import type { Extractor } from './extractors/types.ts';
import { readScope } from './files.ts';
import { defaultOptions, type ScanOptions } from './options.ts';
import { addBundles } from './bundles.ts';
import { createLinker, memoryName } from './references.ts';

const extractors: readonly Extractor[] = [
  markdownExtractor,
  settingsExtractor,
  typescriptExtractor,
];

export function scan(
  root: string,
  overrides: Partial<ScanOptions> = {},
): Graph {
  const options = { ...defaultOptions, ...overrides };
  const rootPath = resolve(root);
  const { files, diagnostics } = readScope(rootPath, options);
  const graph = new GraphBuilder();
  for (const { file, message } of diagnostics) graph.report(file, message);
  // Every file node exists before extraction, so relations can point forward.
  for (const file of files.values()) graph.addNode(fileNode(file));

  const aliases = new Map<string, string>();
  for (const { id, source } of files.values()) {
    const name = memoryName(source);
    if (name && graph.node(id)?.type === 'memory') aliases.set(id, name);
  }
  const context = {
    root: rootPath,
    graph,
    link: createLinker(rootPath, [...files.keys()], graph, aliases),
  };
  for (const file of files.values()) {
    const node = graph.node(file.id);
    const extractor = extractors.find((entry) => entry.matches(file.id));
    if (!node || !extractor) continue;

    try {
      extractor.extract(file, node, context);
    } catch {
      // One malformed file must not take down the whole graph.
      graph.report(file.id, 'Cannot extract relations');
    }
  }

  addBundles(graph, [...files.keys()]);

  const result = graph.build();
  const findings = analyses.flatMap((analyze) => analyze(result, options));

  return { ...result, diagnostics: [...result.diagnostics, ...findings] };
}
