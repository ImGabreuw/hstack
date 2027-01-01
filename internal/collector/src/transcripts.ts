import { createHash } from 'node:crypto';
import {
  closeSync,
  existsSync,
  openSync,
  readSync,
  readdirSync,
  statSync,
} from 'node:fs';
import { join } from 'node:path';
import type { Database } from 'bun:sqlite';
import {
  appendTranscriptLines,
  latestTranscriptFile,
  startTranscriptGeneration,
  type TranscriptFile,
  type TranscriptFileState,
  type TranscriptLine,
} from '@hstack/storage/transcript';
import { dropAccountKeys } from './account.ts';

// Bytes compared to detect a rewritten file.
const prefixLength = 4096;
const newline = 0x0a;

export function discoverTranscripts(projectsDir: string): TranscriptFile[] {
  if (!existsSync(projectsDir)) return [];
  return readdirSync(projectsDir, { withFileTypes: true }).flatMap((project) =>
    project.isDirectory()
      ? projectFiles(join(projectsDir, project.name))
      : [],
  );
}

// Layout: <project>/<session>.jsonl, and <project>/<session>/subagents/agent-*.{jsonl,meta.json}.
function projectFiles(projectDir: string): TranscriptFile[] {
  return readdirSync(projectDir, { withFileTypes: true }).flatMap(
    (entry): TranscriptFile[] => {
      const path = join(projectDir, entry.name);
      if (entry.isFile() && entry.name.endsWith('.jsonl'))
        return [
          {
            path,
            kind: 'session',
            sessionId: entry.name.slice(0, -'.jsonl'.length),
            agentId: null,
          },
        ];
      if (entry.isDirectory()) return subagentFiles(path, entry.name);
      return [];
    },
  );
}

function subagentFiles(sessionDir: string, sessionId: string): TranscriptFile[] {
  const dir = join(sessionDir, 'subagents');
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name): TranscriptFile[] => {
    const path = join(dir, name);
    if (name.endsWith('.meta.json'))
      return [
        {
          path,
          kind: 'subagent_meta',
          sessionId,
          agentId: name.slice(0, -'.meta.json'.length),
        },
      ];
    if (name.endsWith('.jsonl'))
      return [
        {
          path,
          kind: 'subagent',
          sessionId,
          agentId: name.slice(0, -'.jsonl'.length),
        },
      ];
    return [];
  });
}

// Reads only what each file gained since the last sync. Returns the number of lines stored.
export function syncTranscripts(
  db: Database,
  projectsDir: string,
  now = Date.now(),
): number {
  return discoverTranscripts(projectsDir).reduce(
    (total, file) => total + syncFile(db, file, now),
    0,
  );
}

function prefixHash(fd: number, length: number): string {
  const size = Math.min(length, prefixLength);
  const buffer = Buffer.alloc(size);
  readSync(fd, buffer, 0, size, 0);
  return createHash('sha256').update(buffer).digest('hex');
}

function syncFile(db: Database, file: TranscriptFile, now: number): number {
  const fd = openSync(file.path, 'r');
  try {
    const size = statSync(file.path).size;
    const stored = latestTranscriptFile(db, file.path);
    const current =
      stored &&
      size >= stored.byteOffset &&
      prefixHash(fd, stored.byteOffset) === stored.prefixHash
        ? stored
        : startGeneration(db, file, stored, fd, now);

    if (size <= current.byteOffset) return 0;

    const bytes = Buffer.alloc(size - current.byteOffset);
    readSync(fd, bytes, 0, bytes.length, current.byteOffset);
    const { lines, end } = splitCompleteLines(bytes, current.byteOffset);
    if (end === current.byteOffset) return 0;

    appendTranscriptLines(
      db,
      current.fileId,
      file.sessionId,
      lines,
      { byteOffset: end, prefixHash: prefixHash(fd, end) },
      now,
    );
    return lines.length;
  } finally {
    closeSync(fd);
  }
}

function startGeneration(
  db: Database,
  file: TranscriptFile,
  stored: TranscriptFileState | null,
  fd: number,
  now: number,
): TranscriptFileState {
  const generation = (stored?.generation ?? 0) + 1;
  const hash = prefixHash(fd, 0);
  const fileId = startTranscriptGeneration(db, file, generation, hash, now);
  return { fileId, generation, byteOffset: 0, prefixHash: hash };
}

// A line without a newline counts as complete only when it parses. A writer may still be appending to it.
function splitCompleteLines(
  bytes: Buffer,
  start: number,
): { lines: TranscriptLine[]; end: number } {
  const lines: TranscriptLine[] = [];
  let from = 0;
  while (from < bytes.length) {
    const found = bytes.indexOf(newline, from);
    const to = found === -1 ? bytes.length : found;
    const raw = bytes.subarray(from, to);
    const record = parseObject(raw);
    if (found === -1 && record === null) break;
    if (raw.length > 0) lines.push(toLine(start + from, raw, record));
    from = found === -1 ? bytes.length : found + 1;
  }
  return { lines, end: start + from };
}

function parseObject(raw: Buffer): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(raw.toString('utf8'));
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function toLine(
  byteOffset: number,
  raw: Buffer,
  record: Record<string, unknown> | null,
): TranscriptLine {
  if (!record)
    return {
      byteOffset,
      lineType: 'unparsed',
      entryUuid: null,
      occurredAt: null,
      payloadBytes: raw.length,
      payload: Bun.gzipSync(new Uint8Array(raw)),
    };
  const timestamp =
    typeof record.timestamp === 'string' ? Date.parse(record.timestamp) : NaN;
  return {
    byteOffset,
    lineType: typeof record.type === 'string' ? record.type : 'unknown',
    entryUuid: typeof record.uuid === 'string' ? record.uuid : null,
    occurredAt: Number.isFinite(timestamp) ? timestamp : null,
    payloadBytes: raw.length,
    payload: Bun.gzipSync(
      Buffer.from(JSON.stringify(dropAccountKeys(record))),
    ),
  };
}
