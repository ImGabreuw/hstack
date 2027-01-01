import type { Database } from 'bun:sqlite';

export type Json = Record<string, unknown>;

export const asObj = (value: unknown): Json =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Json)
    : {};

export const asArr = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

export const asStr = (value: unknown): string | null =>
  typeof value === 'string' && value.length > 0 ? value : null;

// OTLP integers can arrive as strings, so numeric strings count.
export const asNum = (value: unknown): number | null => {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value))
    return Number(value);
  return null;
};

export function must<T>(row: T | null, what: string): T {
  if (row === null) throw new Error(`missing ${what}`);
  return row;
}

export type TranscriptLine = { at: number | null; value: Json };

export type TranscriptFile = {
  kind: 'session' | 'subagent';
  agentId: string | null;
  path: string;
  lines: TranscriptLine[];
  meta: Json | null;
  firstAt: number;
  lastAt: number;
};

function decodeGzipJson(payload: Uint8Array): Json | null {
  try {
    const value: unknown = JSON.parse(
      new TextDecoder().decode(Bun.gunzipSync(new Uint8Array(payload))),
    );
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Json)
      : null;
  } catch {
    return null;
  }
}

// Reads the latest generation of each transcript file of one session. Subagent metadata joins its file.
export function loadTranscripts(
  db: Database,
  sessionId: string,
): TranscriptFile[] {
  const rows = db
    .query<
      {
        path: string;
        kind: string;
        agent_id: string | null;
        line_type: string;
        occurred_at: number | null;
        payload: Uint8Array;
      },
      [string]
    >(
      `SELECT f.path, f.kind, f.agent_id, l.line_type, l.occurred_at, l.payload
       FROM source_transcript_line l JOIN source_transcript_file f USING (file_id)
       WHERE f.session_id = ?
         AND f.generation = (SELECT max(g.generation) FROM source_transcript_file g WHERE g.path = f.path)
       ORDER BY f.path, l.byte_offset`,
    )
    .all(sessionId);

  const files = new Map<string, TranscriptFile>();
  const metas = new Map<string, Json>();
  for (const row of rows) {
    if (row.line_type === 'unparsed') continue;
    const value = decodeGzipJson(row.payload);
    if (!value) continue;
    if (row.kind === 'subagent_meta') {
      metas.set(row.agent_id ?? '', value);
      continue;
    }
    let file = files.get(row.path);
    if (!file) {
      file = {
        kind: row.kind === 'session' ? 'session' : 'subagent',
        agentId: row.agent_id,
        path: row.path,
        lines: [],
        meta: null,
        firstAt: 0,
        lastAt: 0,
      };
      files.set(row.path, file);
    }
    file.lines.push({ at: row.occurred_at, value });
  }

  return [...files.values()]
    .map((file) => {
      const times = file.lines.flatMap((line) =>
        line.at === null ? [] : [line.at],
      );
      return {
        ...file,
        meta: file.agentId ? (metas.get(file.agentId) ?? null) : null,
        firstAt: times.length ? Math.min(...times) : 0,
        lastAt: times.length ? Math.max(...times) : 0,
      };
    })
    .sort(
      (a, b) =>
        (a.kind === 'session' ? 0 : 1) - (b.kind === 'session' ? 0 : 1) ||
        a.firstAt - b.firstAt ||
        a.path.localeCompare(b.path),
    );
}

// OTLP attributes arrive as a list of { key, value: { stringValue | intValue | ... } }.
export function attributesOf(list: unknown): Record<string, unknown> {
  return Object.fromEntries(
    asArr(list).flatMap((entry): [string, unknown][] => {
      const pair = asObj(entry);
      const key = asStr(pair.key);
      if (!key) return [];
      const value = asObj(pair.value);
      const parsed =
        value.stringValue ??
        value.intValue ??
        value.doubleValue ??
        value.boolValue;
      return parsed === undefined ? [] : [[key, parsed]];
    }),
  );
}

export type OtelRecord = {
  recordHash: string;
  signal: 'log' | 'metric';
  name: string;
  at: number | null;
  attrs: Record<string, unknown>;
  payload: Json;
};

export function loadOtel(db: Database, sessionId: string): OtelRecord[] {
  return db
    .query<
      {
        record_hash: string;
        signal: 'log' | 'metric';
        name: string;
        occurred_at: number | null;
        payload: string;
      },
      [string]
    >(
      `SELECT record_hash, signal, name, occurred_at, payload
       FROM source_otel_record WHERE session_id = ?
       ORDER BY occurred_at, record_id`,
    )
    .all(sessionId)
    .map((row) => {
      const payload = asObj(JSON.parse(row.payload));
      const attributes =
        row.signal === 'metric'
          ? attributesOf(asObj(payload.dataPoint).attributes)
          : attributesOf(payload.attributes);
      return {
        recordHash: row.record_hash,
        signal: row.signal,
        name: row.name,
        at: row.occurred_at,
        attrs: attributes,
        payload,
      };
    });
}

export const flag = (value: unknown): boolean | null => {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
};
