import {
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  existsSync,
} from 'node:fs';
import { basename, extname, join, relative, resolve } from 'node:path';
import type { GraphDiagnostic } from '../lib/graph-types.ts';
import type { ScanOptions } from './options.ts';
import { isInside } from './paths.ts';

export type SourceFile = { id: string; source: string; bytes: number };

/** The only module that reads the configuration tree. Files are data and are never executed. */
export function readScope(rootPath: string, options: ScanOptions) {
  const files = new Map<string, SourceFile>();
  const diagnostics: GraphDiagnostic[] = [];
  const physicalRoot = realpathSync(rootPath);
  const report = (logical: string, message: string) =>
    diagnostics.push({ file: relative(rootPath, logical), message });

  function walk(logical: string, ancestors: ReadonlySet<string>) {
    const name = basename(logical);
    if (options.excluded.has(name) || name.startsWith('.')) return;

    try {
      const physical = realpathSync(logical);
      if (!options.allowExternalSymlinks && !isInside(physicalRoot, physical))
        return void report(logical, 'External symlink excluded');
      if (ancestors.has(physical)) return void report(logical, 'Symlink cycle');

      const stat = statSync(physical);
      if (stat.isDirectory()) {
        const next = new Set(ancestors).add(physical);
        for (const child of readdirSync(logical).sort())
          walk(join(logical, child), next);
        return;
      }
      if (!stat.isFile() || !options.extensions.has(extname(logical))) return;
      if (stat.size > options.maxFileBytes)
        return void report(logical, 'Skipped: file exceeds the size limit');

      const id = relative(rootPath, logical);
      const source = readFileSync(physical, 'utf8');
      files.set(id, { id, source, bytes: stat.size });
    } catch {
      // A scope entry that does not exist is normal; anything else is not.
      if (existsSync(logical)) report(logical, 'Cannot read file');
    }
  }

  // `projects/` also holds transcripts, so only the memory folders are walked.
  function memoryFolders(): string[] {
    const base = resolve(rootPath, options.memoryRoot);
    try {
      return readdirSync(base)
        .sort()
        .map((project) => join(base, project, 'memory'));
    } catch {
      if (existsSync(base)) report(base, 'Cannot read file');
      return [];
    }
  }

  const entries = options.scope.map((item) => resolve(rootPath, item));
  for (const entry of [...entries, ...memoryFolders()]) walk(entry, new Set());

  return { files, diagnostics };
}
