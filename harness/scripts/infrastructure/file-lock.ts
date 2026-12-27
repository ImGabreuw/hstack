import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
const INVALID_LOCK_STALE_MS = 5 * 60 * 1000;
const acquiredLockIdentities = new WeakMap();
function sameFileIdentity(left: fs.BigIntStats, right: fs.BigIntStats) {
  if (left.ino !== right.ino) {
    return false;
  }
  if (process.platform === 'win32' && (!left.dev || !right.dev)) {
    return true;
  }
  return left.dev === right.dev;
}
function createFileLock(lockPath: fs.PathLike, label = 'file') {
  const tempPath = `${lockPath}.create-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  let descriptor;
  let ownedStats;
  try {
    descriptor = fs.openSync(tempPath, 'wx', 0o600);
    fs.writeFileSync(
      descriptor,
      `${JSON.stringify({
        pid: process.pid,
        startedAt: new Date().toISOString(),
        token: crypto.randomBytes(16).toString('hex'),
      })}\n`,
    );
    fs.fsyncSync(descriptor);
    ownedStats = fs.fstatSync(descriptor, { bigint: true });
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.linkSync(tempPath, lockPath);
  } catch (error) {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    fs.rmSync(tempPath, { force: true });
    throw error;
  }
  let released = false;
  const release = () => {
    if (released) return;
    const currentStats = fs.lstatSync(lockPath, { bigint: true });
    if (!sameFileIdentity(currentStats, ownedStats)) {
      throw new Error(
        `Refusing to release a changed ${label} lock: ${lockPath}`,
      );
    }
    const quarantinePath = `${lockPath}.release-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
    fs.renameSync(lockPath, quarantinePath);
    const quarantinedStats = fs.lstatSync(quarantinePath, { bigint: true });
    if (!sameFileIdentity(quarantinedStats, ownedStats)) {
      if (!fs.existsSync(lockPath)) fs.renameSync(quarantinePath, lockPath);
      throw new Error(
        `Refusing to release a changed ${label} lock: ${lockPath}`,
      );
    }
    released = true;
    fs.rmSync(quarantinePath, { force: true });
  };
  acquiredLockIdentities.set(
    release,
    Object.freeze({ dev: ownedStats.dev, ino: ownedStats.ino }),
  );
  try {
    fs.rmSync(tempPath, { force: true });
  } catch (error) {
    try {
      release();
    } catch (releaseError) {
      (error as { releaseError: any }).releaseError = releaseError;
    }
    throw error;
  }
  return release;
}
function getFileLockIdentity(release: WeakKey) {
  const identity = acquiredLockIdentities.get(release);
  if (!identity)
    throw new Error(
      'No acquired file lock identity for this release function.',
    );
  return identity;
}
function inspectFileLock(lockPath: fs.PathLike) {
  const descriptor = fs.openSync(
    lockPath,
    fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0),
  );
  try {
    const stats = fs.fstatSync(descriptor, { bigint: true });
    const pathStats = fs.lstatSync(lockPath, { bigint: true });
    if (
      !stats.isFile() ||
      pathStats.isSymbolicLink() ||
      !pathStats.isFile() ||
      !sameFileIdentity(stats, pathStats)
    ) {
      return { metadata: null, stats };
    }
    let metadata = null;
    const content = fs.readFileSync(descriptor, 'utf8');
    try {
      metadata = JSON.parse(content);
    } catch (_error) {}
    return { metadata, stats };
  } finally {
    fs.closeSync(descriptor);
  }
}
function processIsAlive(pid: number) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}
function recoverFileLock(lockPath: fs.PathLike, label = 'file') {
  const recoveryPath = `${lockPath}.recover`;
  try {
    fs.mkdirSync(recoveryPath, { mode: 0o700 });
  } catch (error) {
    if (error && (error as NodeJS.ErrnoException).code === 'EEXIST')
      return null;
    throw error;
  }
  const quarantinePath = `${lockPath}.stale-${process.pid}-${crypto.randomBytes(8).toString('hex')}`;
  try {
    let inspected;
    try {
      inspected = inspectFileLock(lockPath);
    } catch (error) {
      if (error && (error as NodeJS.ErrnoException).code === 'ENOENT')
        return createFileLock(lockPath, label);
      throw error;
    }
    const validOwner =
      Number.isSafeInteger(inspected.metadata && inspected.metadata.pid) &&
      inspected.metadata.pid > 0;
    const stale = validOwner
      ? !processIsAlive(inspected.metadata.pid)
      : Date.now() - Number(inspected.stats.mtimeMs) >= INVALID_LOCK_STALE_MS;
    if (!stale) return null;
    fs.renameSync(lockPath, quarantinePath);
    const quarantinedStats = fs.lstatSync(quarantinePath, { bigint: true });
    if (!sameFileIdentity(quarantinedStats, inspected.stats)) {
      if (!fs.existsSync(lockPath)) fs.renameSync(quarantinePath, lockPath);
      return null;
    }
    fs.rmSync(quarantinePath, { force: true });
    return createFileLock(lockPath, label);
  } finally {
    fs.rmSync(recoveryPath, { recursive: true, force: true });
    fs.rmSync(quarantinePath, { force: true });
  }
}
function acquireFileLock(
  filePath: string,
  { label = 'file', timeoutMs = 0 } = {},
) {
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0) {
    throw new TypeError('Lock timeoutMs must be a finite non-negative number.');
  }
  const lockPath = `${filePath}.claude.lock`;
  const deadline = performance.now() + timeoutMs;
  const sleeper = new Int32Array(new SharedArrayBuffer(4));
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  while (true) {
    try {
      return createFileLock(lockPath, label);
    } catch (error) {
      if (!error || (error as NodeJS.ErrnoException).code !== 'EEXIST')
        throw error;
    }
    try {
      const recovered = recoverFileLock(lockPath, label);
      if (recovered) return recovered;
    } catch (error) {
      if (
        !error ||
        ((error as NodeJS.ErrnoException).code !== 'EEXIST' &&
          !(
            timeoutMs > 0 && (error as NodeJS.ErrnoException).code === 'ENOENT'
          ))
      )
        throw error;
    }
    const remaining = deadline - performance.now();
    if (remaining <= 0) {
      throw new Error(
        `Another hook process is updating ${label}: ${filePath}. ` +
          `If no hook process is active, inspect and remove ${lockPath}.`,
      );
    }
    Atomics.wait(sleeper, 0, 0, Math.min(10, remaining));
  }
}
function runWithFileLock(filePath: any, callback: () => any, options = {}) {
  const releaseLock = acquireFileLock(filePath, options);
  let primaryError: unknown = null;
  let result;
  try {
    result = callback();
  } catch (error) {
    primaryError = error;
  }
  let releaseError = null;
  try {
    releaseLock();
  } catch (error) {
    releaseError = error;
  }
  if (primaryError) {
    if (releaseError)
      (primaryError as Error & { releaseError?: unknown }).releaseError =
        releaseError;
    throw primaryError;
  }
  if (releaseError) throw releaseError;
  return result;
}
export {
  acquireFileLock,
  getFileLockIdentity,
  runWithFileLock,
  sameFileIdentity,
};
