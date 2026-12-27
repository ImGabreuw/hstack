import { dirname } from 'node:path';
import type { GraphBuilder } from './builder.ts';

/** A skill owns every file packaged in its directory. The path proves it. */
export function addBundles(graph: GraphBuilder, fileIds: readonly string[]) {
  const skills = fileIds.filter((id) => graph.node(id)?.type === 'skill');
  for (const id of fileIds) {
    // The nearest skill wins when skill directories are nested.
    const owner = skills
      .filter((skill) => skill !== id && id.startsWith(dirname(skill) + '/'))
      .sort((a, b) => b.length - a.length)[0];
    if (owner && graph.node(id)?.type !== 'skill')
      graph.addEdge({ source: owner, target: id, type: 'bundles' });
  }
}
