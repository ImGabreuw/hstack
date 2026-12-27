import { count, identity, list, obj, str } from '@harness/utils/telemetry';
import type { EventRow, RequestRow } from '@harness/contracts/telemetry';

export type OtlpEnvelope = {
  resourceLogs: unknown[];
};

export type NormalizedBatch = {
  requests: RequestRow[];
  events: EventRow[];
  rejected: number;
};

type Attributes = Record<string, unknown>;
type EventStatus = Exclude<EventRow['status'], undefined>;

type RawRecord = {
  log: Record<string, unknown>;
  resourceAttributes: Attributes;
};

type RecordOutcome =
  | { kind: 'request'; row: RequestRow }
  | { kind: 'event'; row: EventRow }
  | { kind: 'ignored' }
  | { kind: 'rejected' };

// Allowlist: only these event names are stored. Prompt, response, tool input and file content are never read.
const storedEvents: ReadonlySet<string> = new Set([
  'user_prompt',
  'tool_result',
  'tool_decision',
  'api_error',
  'api_retries_exhausted',
  'skill_activated',
  'hook_execution_complete',
  'mcp_server_connection',
  'compaction',
  'subagent_completed',
]);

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
  const resourceAttributes = readAttributes(
    obj(resourceLog.resource).attributes,
  );

  return list(resourceLog.scopeLogs).flatMap((scopeLog) =>
    list(obj(scopeLog).logRecords).map((log) => ({
      log: obj(log),
      resourceAttributes,
    })),
  );
}

function requestTime(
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

// Exporters send success as the string "true"/"false" for tool events and as a boolean elsewhere.
function flag(value: unknown): boolean | null {
  if (value === true || value === 'true') return true;
  if (value === false || value === 'false') return false;
  return null;
}

function eventStatus(value: unknown): EventStatus {
  const parsed = flag(value);
  if (parsed === null) return null;
  return parsed ? 'success' : 'failure';
}

type EventFields = Pick<
  EventRow,
  'component' | 'status' | 'detail' | 'duration'
>;

function eventFields(name: string, a: Attributes): EventFields {
  switch (name) {
    case 'tool_result':
      return {
        component: str(a.tool_name),
        status: eventStatus(a.success),
        duration: count(a.duration_ms),
      };
    case 'tool_decision':
      return { component: str(a.tool_name), detail: str(a.decision) };
    case 'skill_activated':
      return {
        component: str(a['skill.name']),
        detail: str(a.invocation_trigger),
      };
    case 'hook_execution_complete':
      return {
        component: str(a.hook_event),
        status: (count(a.num_blocking) ?? 0) > 0 ? 'blocked' : 'passed',
        duration: count(a.total_duration_ms),
      };
    case 'mcp_server_connection':
      return {
        component: str(a.server_name),
        status: str(a.status),
        duration: count(a.duration_ms),
      };
    case 'compaction':
      return {
        component: str(a.trigger),
        status: eventStatus(a.success),
        duration: count(a.duration_ms),
      };
    case 'subagent_completed':
      return {
        component: str(a.agent_type),
        duration: count(a.duration_ms),
      };
    case 'api_error':
      return {
        component: str(a.model),
        detail: str(a.status_code),
        duration: count(a.duration_ms),
      };
    case 'api_retries_exhausted':
      return { duration: count(a.total_retry_duration_ms) };
    default:
      return {};
  }
}

// Tool events are identified by tool_use_id: several tool results can share one API request_id.
function eventIdentity(
  name: string,
  session: string,
  attributes: Attributes,
  log: Record<string, unknown>,
): string {
  const toolUse = str(attributes.tool_use_id);
  const fallback = [
    log.timeUnixNano,
    attributes['event.timestamp'],
    attributes['event.sequence'],
    attributes['prompt.id'],
  ];
  return identity('otlp', session, name, toolUse ?? fallback);
}

function normalizeRecord(record: RawRecord, now: number): RecordOutcome {
  const { log } = record;
  const attributes = {
    ...record.resourceAttributes,
    ...readAttributes(log.attributes),
  };
  const session = str(attributes['session.id']);
  const rawName = str(attributes['event.name']) ?? str(log.eventName);
  const name = rawName?.replace(/^claude_code\./, '');

  if (!session || !name) return { kind: 'rejected' };

  const turn = str(attributes['prompt.id']);
  const appVersion = str(attributes['app.version']);
  const time = requestTime(attributes, log.timeUnixNano, now);

  if (name === 'api_request') {
    const requestId =
      str(attributes.request_id) ?? str(attributes.client_request_id);
    const id = requestId
      ? identity('otlp', session, name, requestId)
      : eventIdentity(name, session, attributes, log);

    return {
      kind: 'request',
      row: {
        id,
        session,
        turn,
        model: str(attributes.model),
        effort: str(attributes.effort),
        query: str(attributes.query_source),
        skill: str(attributes['skill.name']),
        agent: str(attributes['agent.name']),
        status: str(attributes.request_status),
        input: count(attributes.input_tokens),
        output: count(attributes.output_tokens),
        write: count(attributes.cache_creation_tokens),
        read: count(attributes.cache_read_tokens),
        duration: count(attributes.duration_ms),
        time,
        appVersion,
      },
    };
  }

  if (!storedEvents.has(name)) return { kind: 'ignored' };

  return {
    kind: 'event',
    row: {
      id: eventIdentity(name, session, attributes, log),
      session,
      turn,
      requestId: str(attributes.request_id),
      kind: name,
      time,
      appVersion,
      ...eventFields(name, attributes),
    },
  };
}

function emptyBatch(): NormalizedBatch {
  return { requests: [], events: [], rejected: 0 };
}

function collectOutcome(
  batch: NormalizedBatch,
  outcome: RecordOutcome,
): NormalizedBatch {
  switch (outcome.kind) {
    case 'request':
      batch.requests.push(outcome.row);
      return batch;
    case 'event':
      batch.events.push(outcome.row);
      return batch;
    case 'rejected':
      batch.rejected += 1;
      return batch;
    case 'ignored':
      return batch;
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

export function parseEnvelope(value: unknown): OtlpEnvelope | null {
  const resourceLogs = obj(value).resourceLogs;

  if (!Array.isArray(resourceLogs)) return null;

  return { resourceLogs };
}

export function normalize(
  envelope: OtlpEnvelope,
  now = Date.now(),
): NormalizedBatch {
  const outcomes = envelope.resourceLogs
    .flatMap(recordsForResource)
    .map((record) => normalizeRecord(record, now));

  return outcomes.reduce(collectOutcome, emptyBatch());
}
