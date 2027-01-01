import { Database } from 'bun:sqlite';
import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  lstatSync,
  openSync,
} from 'node:fs';
import { privateDir } from '@hstack/utils/filesystem';

// Opens a SQLite file that only the current user can read. Refuses symlinks, hard links and foreign owners.
export function openPrivateDatabase(directory: string, path: string): Database {
  privateDir(directory);
  const fd = openSync(
    path,
    constants.O_CREAT |
      constants.O_RDWR |
      constants.O_NOFOLLOW |
      constants.O_NONBLOCK,
    0o600,
  );
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      (process.getuid && stat.uid !== process.getuid())
    )
      throw new Error('unsafe database');
  } finally {
    closeSync(fd);
  }
  if (lstatSync(path).isSymbolicLink()) throw new Error('unsafe database');
  if ((lstatSync(path).mode & 0o777) !== 0o600) chmodSync(path, 0o600);
  const db = new Database(path);
  try {
    db.exec(
      'PRAGMA busy_timeout=350; PRAGMA synchronous=NORMAL; PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;',
    );
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}
