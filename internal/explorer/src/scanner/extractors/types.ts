import type { GraphNode } from '../../lib/graph-types.ts';
import type { GraphBuilder } from '../builder.ts';
import type { SourceFile } from '../files.ts';
import type { Link } from '../references.ts';

export type ExtractContext = {
  root: string;
  graph: GraphBuilder;
  link: Link;
};

/** Reads relations out of one kind of file. Register new ones in `index.ts`. */
export type Extractor = {
  matches: (id: string) => boolean;
  extract: (file: SourceFile, node: GraphNode, context: ExtractContext) => void;
};
