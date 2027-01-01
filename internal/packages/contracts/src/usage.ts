export type UsageRow = Record<string, unknown>;

// Read from telemetry.sqlite usage_ and report_ tables. Rows use the keys the Explorer tables show.
export type Usage = {
  totals: UsageRow | null;
  projects: UsageRow[];
  sessions: UsageRow[];
  prompts: UsageRow[];
  skills: UsageRow[];
  // Instruction files loaded into context, by name.
  rules: UsageRow[];
  agents: UsageRow[];
  models: UsageRow[];
  timeline: UsageRow[];
  events: UsageRow[];
  // Daily component rollups, summed over the window. Not filtered by session.
  components: UsageRow[];
  // Native metric token totals by dimension (input, output, cacheRead, cacheCreation). Account-wide.
  metricTokens: UsageRow[];
  // Latest time of each source, in epoch milliseconds. Null when that source has no data.
  collector: {
    requestsLastAt: number | null;
    metricsLastAt: number | null;
    transcriptLastAt: number | null;
  };
};
