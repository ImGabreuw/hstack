import type {
  ActivityKind,
  ActivityStatus,
  SessionActivity,
  SessionDetail,
  SessionTurn,
} from '@harness/contracts/session';

// Heuristic thresholds for context-pressure notes. They flag, they do not block.
export const skillsPerTurnWarning = 3;
export const rulesPerSessionWarning = 8;

export const activityLabels: Record<ActivityKind, string> = {
  tool: 'Tool',
  agent: 'Agent',
  skill: 'Skill',
  rule: 'Rule',
  hook: 'Blocked hook',
  error: 'API error',
  compaction: 'Compaction',
};

export type TimelineGroup = {
  key: string;
  // 0 is the lead group: activity before the first turn, such as session-start rules.
  turnNumber: number;
  startedAt: number;
  endedAt: number;
  requests: number;
  input: number;
  output: number;
  skills: number;
  activities: SessionActivity[];
};

export type AttentionNote = {
  tone: 'warning' | 'info';
  text: string;
};

export const statusLabels: Record<ActivityStatus, string> = {
  success: 'Success',
  failure: 'Failed',
  blocked: 'Blocked',
  info: 'Info',
};

// One row per activity, in the order it happened. Raw values stay here so filters and sorts compare data, not labels.
export type TimelineRow = {
  id: string;
  turnNumber: number;
  kind: ActivityKind;
  name: string;
  label: string;
  title: string;
  offsetMs: number;
  durationMs: number | null;
  status: ActivityStatus;
};

// Each activity belongs to its turn. Activity without a known turn goes to the last turn that started before it.
export function groupTimeline(detail: SessionDetail): TimelineGroup[] {
  const turnNumbers = new Map<string, number>(
    detail.turns.map((turn, index) => [turn.id, index + 1]),
  );
  const buckets = new Map<number, SessionActivity[]>();

  for (const activity of detail.activities) {
    const number =
      (activity.turnId && turnNumbers.get(activity.turnId)) ||
      turnNumberAt(detail.turns, activity.startedAt);
    buckets.set(number, [...(buckets.get(number) ?? []), activity]);
  }

  const numbers = [0, ...detail.turns.map((_, index) => index + 1)];
  return numbers.flatMap((turnNumber) => {
    const turn = detail.turns[turnNumber - 1];
    const items = buckets.get(turnNumber) ?? [];
    if (!turn && items.length === 0) return [];

    return [groupOf(turnNumber, turn, items)];
  });
}

function turnNumberAt(turns: SessionTurn[], time: number): number {
  let number = 0;
  turns.forEach((turn, index) => {
    if (turn.startedAt <= time) number = index + 1;
  });
  return number;
}

function groupOf(
  turnNumber: number,
  turn: SessionTurn | undefined,
  items: SessionActivity[],
): TimelineGroup {
  const times = [
    ...(turn ? [turn.startedAt, turn.endedAt] : []),
    ...items.flatMap((item) => [item.startedAt, item.endedAt]),
  ];

  return {
    key: turn ? turn.id : `lead-${turnNumber}`,
    turnNumber,
    startedAt: Math.min(...times),
    endedAt: Math.max(...times),
    requests: turn?.requests ?? 0,
    input: turn?.input ?? 0,
    output: turn?.output ?? 0,
    skills: items.filter((item) => item.kind === 'skill').length,
    activities: [...items].sort((a, b) => a.startedAt - b.startedAt),
  };
}

// Rules are stored as file paths. The file name is enough on a row; the full path stays in the tooltip.
export function displayName(item: SessionActivity): string {
  return item.kind === 'rule'
    ? (item.name.split('/').at(-1) ?? item.name)
    : item.name;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)} s`;

  const seconds = Math.round(ms / 1000);
  return `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`;
}

function describe(item: SessionActivity): string {
  const parts = [activityLabels[item.kind], displayName(item)];
  if (item.durationMs !== null) parts.push(formatDuration(item.durationMs));
  if (item.status === 'failure') parts.push('failed');
  if (item.status === 'blocked') parts.push('blocked');
  return parts.join(' · ');
}

// Flattens turn groups into rows. Offsets are measured from the session start, so the table reads as a sequence.
export function timelineRows(
  groups: TimelineGroup[],
  sessionStart: number,
): TimelineRow[] {
  return groups.flatMap((group) =>
    group.activities.map((activity) => ({
      id: activity.id,
      turnNumber: group.turnNumber,
      kind: activity.kind,
      name: activity.name,
      label: displayName(activity),
      title: describe(activity),
      offsetMs: activity.startedAt - sessionStart,
      durationMs: activity.durationMs,
      status: activity.status,
    })),
  );
}

// A turn is a parent row whose children are its activity rows, so the table can expand and collapse it.
export type TurnNode = {
  id: string;
  turnNumber: number;
  subRows: TimelineRow[];
};

export function timelineTree(rows: TimelineRow[]): TurnNode[] {
  const turns = new Map<number, TimelineRow[]>();
  for (const row of rows)
    turns.set(row.turnNumber, [...(turns.get(row.turnNumber) ?? []), row]);

  return [...turns]
    .sort(([a], [b]) => a - b)
    .map(([turnNumber, subRows]) => ({
      id: `turn-${turnNumber}`,
      turnNumber,
      subRows,
    }));
}

export function isFlagged(status: ActivityStatus): boolean {
  return status === 'failure' || status === 'blocked';
}

export function turnHeading(turnNumber: number): string {
  return turnNumber === 0 ? 'Before the first turn' : `Turn ${turnNumber}`;
}

function countOf(detail: SessionDetail, kind: SessionActivity['kind']) {
  return detail.activities.filter((item) => item.kind === kind);
}

function plural(count: number, singular: string, pluralForm: string): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

// Objective facts that can explain a slow or noisy session. Empty when nothing stands out.
export function attentionNotes(
  detail: SessionDetail,
  groups: TimelineGroup[],
): AttentionNote[] {
  const notes: AttentionNote[] = [];

  const heavyTurns = groups.filter(
    (group) => group.skills >= skillsPerTurnWarning,
  );
  if (heavyTurns.length > 0)
    notes.push({
      tone: 'warning',
      text: `${plural(heavyTurns.length, 'turn', 'turns')} activated ${skillsPerTurnWarning}+ skills at once. Each one adds context.`,
    });

  const rules = new Set(countOf(detail, 'rule').map((item) => item.name));
  if (rules.size >= rulesPerSessionWarning)
    notes.push({
      tone: 'warning',
      text: `${plural(rules.size, 'rule', 'rules')} loaded in this session. Check whether all of them apply.`,
    });

  const compactions = countOf(detail, 'compaction').length;
  if (compactions > 0)
    notes.push({
      tone: 'warning',
      text: `Context was compacted ${plural(compactions, 'time', 'times')}.`,
    });

  const failures = countOf(detail, 'tool').filter(
    (item) => item.status === 'failure',
  ).length;
  if (failures > 0)
    notes.push({
      tone: 'warning',
      text: `${plural(failures, 'tool call', 'tool calls')} failed.`,
    });

  const errors = countOf(detail, 'error').length;
  if (errors > 0)
    notes.push({
      tone: 'warning',
      text: `${plural(errors, 'API error', 'API errors')} during this session.`,
    });

  const blocked = countOf(detail, 'hook').length;
  if (blocked > 0)
    notes.push({
      tone: 'info',
      text: `${plural(blocked, 'action was', 'actions were')} blocked by hooks.`,
    });

  return notes;
}
