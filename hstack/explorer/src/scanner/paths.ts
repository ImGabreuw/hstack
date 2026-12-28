import { isAbsolute, relative, sep } from 'node:path';

export function isInside(root: string, path: string): boolean {
  const fromRoot = relative(root, path);

  return (
    fromRoot !== '..' &&
    !fromRoot.startsWith('..' + sep) &&
    !isAbsolute(fromRoot)
  );
}
