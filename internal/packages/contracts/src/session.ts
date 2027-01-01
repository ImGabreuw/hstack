// One session's activity, in epoch milliseconds. Activities with a duration are bars; the rest are markers.
export const activityKinds = [
  'tool',
  'agent',
  'skill',
  'rule',
  'hook',
  'error',
  'compaction',
] as const;
export type ActivityKind = (typeof activityKinds)[number];

export const activityStatuses = [
  'success',
  'failure',
  'blocked',
  'info',
] as const;
export type ActivityStatus = (typeof activityStatuses)[number];

export type SessionActivity = {
  id: string;
  kind: ActivityKind;
  name: string;
  detail: string | null;
  promptId: string | null;
  status: ActivityStatus;
  startedAt: number;
  endedAt: number;
  durationMs: number | null;
};

export type SessionPrompt = {
  id: string;
  startedAt: number;
  endedAt: number;
  requests: number;
  input: number;
  output: number;
};

export type SessionDetail = {
  sessionId: string;
  projectId: string | null;
  title: string | null;
  startedAt: number | null;
  endedAt: number | null;
  totals: { requests: number; input: number; output: number };
  prompts: SessionPrompt[];
  activities: SessionActivity[];
};
