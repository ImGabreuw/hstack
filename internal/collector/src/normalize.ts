import { list, obj, str } from '@hstack/utils/telemetry';
import type { SourceRecord } from '@hstack/storage/source';
import { dropAccountAttributes } from './account.ts';

export type OtlpEnvelope = {
  resourceLogs: unknown[];
};

export type NormalizedBatch = {
  source: SourceRecord[];
  rejected: number;
};

type Attributes = Record<string, unknown>;

type RawRecord = {
  log: Record<string, unknown>;
  resourceAttributes: Attributes;
  resourceJson: string;
};

function attributeEntry(value: unknown): [string, unknown][] {
  const pair = obj(value);
  const key = str(pair.key);

  if (!key) return [];

  const attribute = obj(pair.value);
  const attributeValue =
    attribute.stringValue ??
    attribute.intValue ??
    attribute.doubleValue ??
    attribute.boolValue;

  return [[key, attributeValue]];
}

function readAttributes(value: unknown): Attributes {
  return Object.fromEntries(list(value).flatMap(attributeEntry));
}

function recordsForResource(value: unknown): RawRecord[] {
  const resourceLog = obj(value);
  const resourceList = obj(resourceLog.resource).attributes;
  const resourceAttributes = readAttributes(resourceList);
  const resourceJson = JSON.stringify(dropAccountAttributes(resourceList));

  return list(resourceLog.scopeLogs).flatMap((scopeLog) =>
    list(obj(scopeLog).logRecords).map((log) => ({
      log: obj(log),
      resourceAttributes,
      resourceJson,
    })),
  );
}

function occurredAt(
  attributes: Attributes,
  rawTime: unknown,
  now: number,
): number {
  let timestamp: number;

  if (typeof attributes['event.timestamp'] === 'string') {
    timestamp = Date.parse(attributes['event.timestamp']);
  } else {
    timestamp = Number(rawTime) / 1e6;
  }

  if (!Number.isFinite(timestamp) || timestamp <= 0) return now;

  return Math.floor(timestamp);
}

// Keeps every log record that names its session and event. The payload is the record as received,
// without account attributes. Nothing is dropped by event name: the derivation decides what matters.
export function normalize(
  envelope: OtlpEnvelope,
  now = Date.now(),
): NormalizedBatch {
  const batch: NormalizedBatch = { source: [], rejected: 0 };

  for (const record of envelope.resourceLogs.flatMap(recordsForResource)) {
    const { log } = record;
    const attributes = {
      ...record.resourceAttributes,
      ...readAttributes(log.attributes),
    };
    const session = str(attributes['session.id']);
    const rawName = str(attributes['event.name']) ?? str(log.eventName);
    const name = rawName?.replace(/^claude_code\./, '');

    if (!session || !name) {
      batch.rejected += 1;
      continue;
    }

    batch.source.push({
      signal: 'log',
      name,
      session,
      occurredAt: occurredAt(attributes, log.timeUnixNano, now),
      resource: record.resourceJson,
      payload: JSON.stringify({
        ...log,
        attributes: dropAccountAttributes(log.attributes),
      }),
    });
  }

  return batch;
}

export function parseEnvelope(value: unknown): OtlpEnvelope | null {
  const resourceLogs = obj(value).resourceLogs;

  if (!Array.isArray(resourceLogs)) return null;

  return { resourceLogs };
}
