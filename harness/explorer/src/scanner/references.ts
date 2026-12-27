import { existsSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import type { GraphEdgeType } from '../lib/graph-types.ts';
import type { GraphBuilder } from './builder.ts';
import { isInside } from './paths.ts';

export type Reference = {
  from: string;
  raw: string;
  type: GraphEdgeType;
  line?: number;
  /** Wikilinks and skill names may match any file by basename. */
  byName?: boolean;
};

const suffixes = ['', '.md', '/SKILL.md', '.ts', '/index.ts'];

function absoluteTarget(root: string, from: string, target: string): string {
  // `~/` assumes the configuration root sits directly in the home directory.
  if (target.startsWith('~/')) return resolve(root, '..', target.slice(2));

  return resolve(root, dirname(from), target);
}

function decode(target: string): string {
  try {
    return decodeURIComponent(target);
  } catch {
    return target; // A literal `%` is a valid file name.
  }
}

/** Memory notes link to each other by the `name:` in their header. */
export function memoryName(source: string): string | undefined {
  return source.match(/^---\r?\n[\s\S]*?^name:\s*["']?([\w./-]+)/m)?.[1];
}

const isMemory = (id: string) => /^projects\/[^/]+\/memory\//.test(id);

function matchesName(id: string, name: string): boolean {
  return (
    id.replace(/\.md$/, '') === name ||
    basename(id, '.md') === name ||
    (basename(id) === 'SKILL.md' && basename(dirname(id)) === name)
  );
}

export function createLinker(
  root: string,
  fileIds: readonly string[],
  graph: GraphBuilder,
  aliases: ReadonlyMap<string, string> = new Map(),
) {
  const known = new Set(fileIds);

  /** Memory is private to its project, so a memory note only sees its siblings. */
  function byNameMatches(from: string, name: string): string[] {
    const matches = fileIds.filter(
      (id) => matchesName(id, name) || aliases.get(id) === name,
    );
    const local = matches.filter((id) => dirname(id) === dirname(from));
    if (isMemory(from) || local.length === 1) return local;

    return matches.filter((id) => !isMemory(id));
  }

  return function link({ from, raw, type, line, byName }: Reference): void {
    const written = raw.split('#')[0] ?? '';
    if (!written || /^[a-z][a-z0-9+.-]*:/i.test(written)) return;

    const target = decode(written);
    const absolute = absoluteTarget(root, from, target);
    const path = relative(root, absolute);
    let found = suffixes
      .map((suffix) => path + suffix)
      .find((id) => known.has(id));

    if (!found && byName) {
      const matches = byNameMatches(from, target);
      if (matches.length > 1)
        return graph.report(from, 'Ambiguous wikilink: ' + raw);
      found = matches[0];
    }

    // A memory wikilink with no target marks a note still to be written.
    if (!found && byName && isMemory(from))
      found = graph.addVirtualNode(
        `missing:${dirname(from)}/${target}`,
        target,
        'memory',
      );

    if (!found && !isInside(root, absolute))
      found = graph.addVirtualNode(
        'external:' + absolute,
        basename(absolute),
        'external',
      );

    if (!found) {
      // The file may exist and simply be outside the scanned scope.
      if (existsSync(absolute)) return;

      return graph.report(from, `Unresolved ${type}: ${raw}`);
    }

    graph.addEdge({ source: from, target: found, type, line });
  };
}

export type Link = ReturnType<typeof createLinker>;
