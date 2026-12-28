export type UsageRow = Record<string, unknown>;

export type Usage = {
  totals: UsageRow | null;
  projects: UsageRow[];
  sessions: UsageRow[];
  turns: UsageRow[];
  skills: UsageRow[];
  // Instruction files loaded, by path and load reason. Native instruction_load events.
  rules: UsageRow[];
  agents: UsageRow[];
  models: UsageRow[];
  timeline: UsageRow[];
  events: UsageRow[];
  components: UsageRow[];
  diagnostics: UsageRow[];
  // Native metric token totals by dimension (input, output, cacheRead, cacheCreation). Account-wide.
  metricTokens: UsageRow[];
  // Latest subscription sample per window (five_hour, seven_day). Account-wide.
  subscription: UsageRow[];
  // Last receipt per signal, in epoch milliseconds. Null when nothing was received.
  collector: {
    logsLastAt: number | null;
    metricsLastAt: number | null;
    quotaLastAt: number | null;
  };
};
