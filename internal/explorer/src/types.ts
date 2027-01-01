import { detectorNames } from '@hstack/contracts/findings';
import type {
  Histogram,
  Report,
  ReportDetector,
  ReportFinding,
} from '@hstack/contracts/report';
import {
  graphEdgeTypes,
  graphNodeTypes,
  type Graph,
} from './lib/graph-types.ts';
import type { Usage, UsageRow } from '@hstack/contracts/usage';
import {
  activityKinds,
  activityStatuses,
  type SessionActivity,
  type SessionDetail,
  type SessionPrompt,
} from '@hstack/contracts/session';
export type { Usage, UsageRow } from '@hstack/contracts/usage';
export type { SessionDetail, SessionActivity } from '@hstack/contracts/session';

const numberFormatter = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 2,
});
const dateFormatter = new Intl.DateTimeFormat('en-US', {
  dateStyle: 'medium',
  timeStyle: 'short',
  timeZone: 'America/Sao_Paulo',
});

export function fmt(value: unknown): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return String(value ?? '—');
  }

  return numberFormatter.format(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isUsageRow(value: unknown): value is UsageRow {
  return isRecord(value);
}

function isUsageRows(value: unknown): value is UsageRow[] {
  return Array.isArray(value) && value.every(isUsageRow);
}

function isUsage(value: unknown): value is Usage {
  if (!isRecord(value)) return false;

  const rowCollections = [
    value.projects,
    value.sessions,
    value.prompts,
    value.skills,
    value.rules,
    value.agents,
    value.models,
    value.timeline,
    value.events,
    value.components,
    value.metricTokens,
  ];

  return (
    (value.totals === null || isUsageRow(value.totals)) &&
    rowCollections.every(isUsageRows) &&
    isRecord(value.collector)
  );
}

export function parseUsage(value: unknown): Usage {
  if (!isUsage(value)) throw new Error('Invalid telemetry response');

  return value;
}

function isReportFinding(value: unknown): value is ReportFinding {
  return (
    isRecord(value) &&
    typeof value.findingId === 'string' &&
    typeof value.occurrences === 'number' &&
    isRecord(value.evidence)
  );
}

function isHistogram(value: unknown): value is Histogram {
  return (
    isRecord(value) &&
    Array.isArray(value.bins) &&
    typeof value.samples === 'number' &&
    typeof value.axisMax === 'number' &&
    typeof value.overflow === 'number' &&
    (value.thresholdBin === null || typeof value.thresholdBin === 'number')
  );
}

function isReportDetector(value: unknown): value is ReportDetector {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    (detectorNames as readonly string[]).includes(value.name) &&
    typeof value.findings === 'number' &&
    Array.isArray(value.top) &&
    value.top.every(isReportFinding) &&
    (value.histogram === null || isHistogram(value.histogram))
  );
}

export function parseReport(value: unknown): Report {
  if (!isRecord(value) || !Array.isArray(value.detectors)) {
    throw new Error('Invalid report response');
  }
  if (!value.detectors.every(isReportDetector))
    throw new Error('Invalid report response');

  return value as Report;
}

function isGraph(value: unknown): value is Graph {
  if (!isRecord(value)) return false;
  if (!Array.isArray(value.nodes) || !Array.isArray(value.edges)) return false;
  if (!Array.isArray(value.diagnostics)) return false;

  return (
    value.nodes.every(isGraphNode) &&
    value.edges.every(isGraphEdge) &&
    value.diagnostics.every(isDiagnostic)
  );
}

function isGraphNode(value: unknown): value is Graph['nodes'][number] {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    typeof value.label === 'string' &&
    isGraphNodeType(value.type) &&
    isOptionalNumber(value, 'bytes') &&
    isOptionalNumber(value, 'tokens') &&
    isOptionalString(value, 'hash') &&
    isOptionalRecord(value, 'metadata')
  );
}

function isGraphEdge(value: unknown): value is Graph['edges'][number] {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    typeof value.source === 'string' &&
    typeof value.target === 'string' &&
    isGraphEdgeType(value.type) &&
    typeof value.evidence === 'string' &&
    isOptionalString(value, 'condition') &&
    isOptionalNumber(value, 'line')
  );
}

function isGraphNodeType(
  value: unknown,
): value is Graph['nodes'][number]['type'] {
  return (
    typeof value === 'string' && graphNodeTypes.some((type) => type === value)
  );
}

function isGraphEdgeType(
  value: unknown,
): value is Graph['edges'][number]['type'] {
  return (
    typeof value === 'string' && graphEdgeTypes.some((type) => type === value)
  );
}

function isDiagnostic(value: unknown): value is Graph['diagnostics'][number] {
  if (!isRecord(value)) return false;

  return typeof value.file === 'string' && typeof value.message === 'string';
}

function isOptionalString(
  record: Record<string, unknown>,
  key: string,
): boolean {
  return (
    !(key in record) ||
    record[key] === undefined ||
    typeof record[key] === 'string'
  );
}

function isOptionalNumber(
  record: Record<string, unknown>,
  key: string,
): boolean {
  return (
    !(key in record) ||
    record[key] === undefined ||
    typeof record[key] === 'number'
  );
}

function isOptionalRecord(
  record: Record<string, unknown>,
  key: string,
): boolean {
  return !(key in record) || record[key] === undefined || isRecord(record[key]);
}

export function parseGraph(value: unknown): Graph {
  if (!isGraph(value)) throw new Error('Invalid graph response');

  return value;
}

function isOneOf<const T extends readonly string[]>(
  options: T,
  value: unknown,
): value is T[number] {
  return (
    typeof value === 'string' && options.some((option) => option === value)
  );
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string';
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || typeof value === 'number';
}

function isSessionActivity(value: unknown): value is SessionActivity {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    isOneOf(activityKinds, value.kind) &&
    typeof value.name === 'string' &&
    isNullableString(value.detail) &&
    isNullableString(value.promptId) &&
    isOneOf(activityStatuses, value.status) &&
    typeof value.startedAt === 'number' &&
    typeof value.endedAt === 'number' &&
    isNullableNumber(value.durationMs)
  );
}

function isSessionPrompt(value: unknown): value is SessionPrompt {
  if (!isRecord(value)) return false;

  return (
    typeof value.id === 'string' &&
    typeof value.startedAt === 'number' &&
    typeof value.endedAt === 'number' &&
    typeof value.requests === 'number' &&
    typeof value.input === 'number' &&
    typeof value.output === 'number'
  );
}

function isSessionDetail(value: unknown): value is SessionDetail {
  if (!isRecord(value) || !isRecord(value.totals)) return false;

  return (
    typeof value.sessionId === 'string' &&
    isNullableString(value.projectId) &&
    isNullableString(value.title) &&
    isNullableNumber(value.startedAt) &&
    isNullableNumber(value.endedAt) &&
    Array.isArray(value.prompts) &&
    value.prompts.every(isSessionPrompt) &&
    Array.isArray(value.activities) &&
    value.activities.every(isSessionActivity)
  );
}

export function parseSessionDetail(value: unknown): SessionDetail {
  if (!isSessionDetail(value)) throw new Error('Invalid session response');

  return value;
}

export function rowText(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

export function formatTimestamp(value: unknown): string {
  const timestamp = Number(value);
  if (!Number.isFinite(timestamp)) return '—';

  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '—';

  return dateFormatter.format(date);
}
