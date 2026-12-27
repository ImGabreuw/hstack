import {
  lstatSync,
  realpathSync,
  mkdirSync,
  constants,
  openSync,
  fstatSync,
  closeSync,
  readSync,
} from 'node:fs';
import { isAbsolute, relative, resolve, sep } from 'node:path';
export function existsOrUncertain(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch (e) {
    return !(
      typeof e === 'object' &&
      e !== null &&
      'code' in e &&
      e.code === 'ENOENT'
    );
  }
}
function canonical(path: string): string {
  return realpathSync(resolve(path));
}
export function projectIdentity(
  cwd: string,
  root = process.env.CLAUDE_PROJECT_DIR,
): string {
  const current = canonical(cwd);
  if (!root || !isAbsolute(root)) return current;
  try {
    const candidate = canonical(root),
      rel = relative(candidate, current);
    if (
      rel === '' ||
      (!isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + sep))
    )
      return candidate;
  } catch {}
  return current;
}
export function tail(
  path: string,
  maxBytes = 1024 * 1024,
): {
  text: string;
  size: number;
  truncated: boolean;
} {
  if (!isAbsolute(path)) throw new Error('expected absolute transcript path');
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new Error('not a regular transcript');
    const n = Math.min(stat.size, maxBytes);
    const start = stat.size - n;
    const buffer = Buffer.alloc(n);
    const bytes = readSync(fd, buffer, 0, n, start);
    let text = buffer.subarray(0, bytes).toString('utf8');
    if (start > 0) {
      const first = text.indexOf('\n');
      text = first < 0 ? '' : text.slice(first + 1);
    }
    return { text, size: stat.size, truncated: start > 0 };
  } finally {
    closeSync(fd);
  }
}
