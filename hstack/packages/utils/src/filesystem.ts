import { chmodSync, lstatSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

export const digest = (value: string) =>
  createHash('sha256').update(value).digest('hex');

export function privateDir(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  const stat = lstatSync(path);
  if (
    !stat.isDirectory() ||
    stat.isSymbolicLink() ||
    (process.getuid && stat.uid !== process.getuid())
  )
    throw new Error('unsafe state directory');
  if ((stat.mode & 0o777) !== 0o700) chmodSync(path, 0o700);
}
