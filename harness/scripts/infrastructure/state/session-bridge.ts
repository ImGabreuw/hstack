import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { writeFileAtomic } from '../atomic-write.ts';
const MAX_SESSION_ID_LENGTH = 64;
function sanitizeSessionId(raw: string | undefined) {
  if (!raw || typeof raw !== 'string') return null;
  if (/[/\\]|\.\./.test(raw)) return null;
  const safe = raw
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, MAX_SESSION_ID_LENGTH);
  return safe || null;
}
function getBridgePath(sessionId: any) {
  return path.join(os.tmpdir(), `claude-metrics-${sessionId}.json`);
}
function readBridge(sessionId: string) {
  try {
    const raw = fs.readFileSync(getBridgePath(sessionId), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}
function contextObservationPath(sessionId: any) {
  return path.join(os.tmpdir(), `claude-metrics-${sessionId}.context.json`);
}
function isContextPercentage(remaining: number) {
  return Number.isFinite(remaining) && remaining >= 0 && remaining <= 100;
}
function writeContextObservation(sessionId: any, remaining: any) {
  if (!isContextPercentage(remaining)) return;
  writeFileAtomic(
    contextObservationPath(sessionId),
    JSON.stringify({ remaining, observedAt: Date.now() }),
  );
}
function readContextObservation(sessionId: string) {
  try {
    const observation = JSON.parse(
      fs.readFileSync(contextObservationPath(sessionId), 'utf8'),
    );
    if (
      !isContextPercentage(observation?.remaining) ||
      !Number.isFinite(observation?.observedAt)
    )
      return null;
    return observation;
  } catch {
    return null;
  }
}
function writeBridgeAtomic(sessionId: string, data: any) {
  const target = getBridgePath(sessionId);
  const tmp = `${target}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(data), 'utf8');
  try {
    renameWithRetry(tmp, target);
  } catch (err) {
    try {
      fs.unlinkSync(tmp);
    } catch {}
    throw err;
  }
}
function renameWithRetry(tmp: fs.PathLike, target: fs.PathLike) {
  const RETRY_CODES = new Set(['EPERM', 'EACCES', 'EBUSY']);
  const MAX_ATTEMPTS = 5;
  for (let attempt = 0; ; attempt++) {
    try {
      fs.renameSync(tmp, target);
      return;
    } catch (err) {
      if (
        attempt + 1 >= MAX_ATTEMPTS ||
        !RETRY_CODES.has((err as NodeJS.ErrnoException).code!)
      ) {
        throw err;
      }
      const delayMs = 20 << attempt;
      try {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, delayMs);
      } catch {
        const until = Date.now() + delayMs;
        while (Date.now() < until) {}
      }
    }
  }
}
function resolveSessionId() {
  const raw = process.env.CLAUDE_SESSION_ID || '';
  return sanitizeSessionId(raw);
}
export {
  sanitizeSessionId,
  getBridgePath,
  readBridge,
  writeBridgeAtomic,
  writeContextObservation,
  readContextObservation,
  renameWithRetry,
  resolveSessionId,
  MAX_SESSION_ID_LENGTH,
};
