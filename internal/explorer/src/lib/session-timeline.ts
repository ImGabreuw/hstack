import type {
  ActivityKind,
  ActivityStatus,
  SessionActivity,
  SessionDetail,
  SessionPrompt,
} from '@hstack/contracts/session';

// Heuristic thresholds for context-pressure notes. They flag, they do not block.
export const skillsPerPromptWarning = 3;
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
  // 0 is the lead group: activity before the first prompt, such as session-start rules.
  promptNumber: number;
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
  promptNumber: number;
  kind: ActivityKind;
  name: string;
  label: string;
  title: string;
  offsetMs: number;
  durationMs: number | null;
  status: ActivityStatus;
};

// Each activity belongs to its prompt. Activity without a known prompt goes to the last prompt that started before it.
export function groupTimeline(detail: SessionDetail): TimelineGroup[] {
  const promptNumbers = new Map<string, number>(
    detail.prompts.map((prompt, index) => [prompt.id, index + 1]),
  );
  const buckets = new Map<number, SessionActivity[]>();

  for (const activity of detail.activities) {
    const number =
      (activity.promptId && promptNumbers.get(activity.promptId)) ||
      promptNumberAt(detail.prompts, activity.startedAt);
    buckets.set(number, [...(buckets.get(number) ?? []), activity]);
  }

  const numbers = [0, ...detail.prompts.map((_, index) => index + 1)];
  return numbers.flatMap((promptNumber) => {
    const prompt = detail.prompts[promptNumber - 1];
    const items = buckets.get(promptNumber) ?? [];
    if (!prompt && items.length === 0) return [];

    return [groupOf(promptNumber, prompt, items)];
  });
}

function promptNumberAt(prompts: SessionPrompt[], time: number): number {
  let number = 0;
  prompts.forEach((prompt, index) => {
    if (prompt.startedAt <= time) number = index + 1;
  });
  return number;
}

function groupOf(
  promptNumber: number,
  prompt: SessionPrompt | undefined,
  items: SessionActivity[],
): TimelineGroup {
  const times = [
    ...(prompt ? [prompt.startedAt, prompt.endedAt] : []),
    ...items.flatMap((item) => [item.startedAt, item.endedAt]),
  ];

  return {
    key: prompt ? prompt.id : `lead-${promptNumber}`,
    promptNumber,
    startedAt: Math.min(...times),
    endedAt: Math.max(...times),
    requests: prompt?.requests ?? 0,
    input: prompt?.input ?? 0,
    output: prompt?.output ?? 0,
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

// Flattens prompt groups into rows. Offsets are measured from the session start, so the table reads as a sequence.
export function timelineRows(
  groups: TimelineGroup[],
  sessionStart: number,
): TimelineRow[] {
  return groups.flatMap((group) =>
    group.activities.map((activity) => ({
      id: activity.id,
      promptNumber: group.promptNumber,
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

// A prompt is a parent row whose children are its activity rows, so the table can expand and collapse it.
export type PromptNode = {
  id: string;
  promptNumber: number;
  subRows: TimelineRow[];
};

export function timelineTree(rows: TimelineRow[]): PromptNode[] {
  const prompts = new Map<number, TimelineRow[]>();
  for (const row of rows)
    prompts.set(row.promptNumber, [...(prompts.get(row.promptNumber) ?? []), row]);

  return [...prompts]
    .sort(([a], [b]) => a - b)
    .map(([promptNumber, subRows]) => ({
      id: `prompt-${promptNumber}`,
      promptNumber,
      subRows,
    }));
}

export function isFlagged(status: ActivityStatus): boolean {
  return status === 'failure' || status === 'blocked';
}

export function promptHeading(promptNumber: number): string {
  return promptNumber === 0 ? 'Before the first prompt' : `Prompt ${promptNumber}`;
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

  const heavyPrompts = groups.filter(
    (group) => group.skills >= skillsPerPromptWarning,
  );
  if (heavyPrompts.length > 0)
    notes.push({
      tone: 'warning',
      text: `${plural(heavyPrompts.length, 'prompt', 'prompts')} activated ${skillsPerPromptWarning}+ skills at once. Each one adds context.`,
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
