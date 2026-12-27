export type RequestRow = {
  id: string;
  session: string;
  turn: string | null;
  model: string | null;
  effort: string | null;
  query: string | null;
  skill: string | null;
  agent: string | null;
  status: string | null;
  input: number | null;
  output: number | null;
  write: number | null;
  read: number | null;
  duration: number | null;
  time: number;
  appVersion: string | null;
};

export type EventRow = {
  id: string;
  session: string;
  turn?: string | null;
  requestId?: string | null;
  kind: string;
  component?: string | null;
  status?: string | null;
  detail?: string | null;
  duration?: number | null;
  appVersion?: string | null;
  time: number;
};

export type MetricPoint = {
  id: string;
  metric: string;
  dimension: string | null;
  session: string | null;
  model: string | null;
  query: string | null;
  effort: string | null;
  appVersion: string | null;
  start: number;
  end: number;
  value: number;
};

export type QuotaSample = {
  profile: string;
  window: 'five_hour' | 'seven_day';
  usedPercentage: number;
  resetsAt: number;
  observedAt: number;
};

export type ContextSample = {
  session: string;
  observedAt: number;
  model: string | null;
  usedPercentage: number | null;
  windowSize: number | null;
  totalInput: number | null;
  cacheRead: number | null;
  cacheCreation: number | null;
};
