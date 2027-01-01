// Detector rules shared by the collector, which decides the findings, and the Explorer, which shows them.
// Changing a threshold changes what the stored rows mean, so bump DETECTOR_VERSION with it.
export const DETECTOR_VERSION = 1;

export const THRESHOLDS = {
  listedMinSessions: 5,
  largeResultMinTokens: 5_000,
  largeResultMinRequests: 20,
  rereadMinCount: 2,
  cacheRebuildMinWriteTokens: 10_000,
  heavyInitialMinTokens: 60_000,
  auxiliaryMinShare: 0.25,
  auxiliaryMinRequests: 20,
  hookMinRuns: 5,
  hookMinCharsPerRun: 1_000,
  highContextTokens: 150_000,
  highContextMinRequests: 10,
  failureMinCount: 3,
} as const;

export const detectorNames = [
  'listed_never_invoked',
  'large_tool_result_kept',
  'file_reread_unchanged',
  'cache_rebuilt_mid_session',
  'heavy_initial_context',
  'heavy_auxiliary_requests',
  'verbose_hook_context',
  'prolonged_high_context',
  'repeated_tool_failure',
] as const;

export type DetectorName = (typeof detectorNames)[number];

// A threshold on one measured value per unit. The Diagnostics screen plots the units as a histogram.
export type Distribution = {
  unit: 'tokens' | 'chars';
  // What one sample is, in the words the Diagnostics screen shows.
  population: string;
  threshold: number;
};

export type DetectorInfo = {
  label: string;
  // What to do about a finding.
  action: string;
  rule: string;
  distribution: Distribution | null;
};

// In the order the Diagnostics screen lists them.
export const detectors: Record<DetectorName, DetectorInfo> = {
  listed_never_invoked: {
    label: 'Listed, never invoked',
    action: 'Remove or disable what you never use.',
    rule: `Listed in at least ${THRESHOLDS.listedMinSessions} sessions, with no invocation.`,
    distribution: null,
  },
  large_tool_result_kept: {
    label: 'Large tool result kept',
    action: 'Narrow the output, or delegate the read to a subagent.',
    rule: `At least ${THRESHOLDS.largeResultMinTokens.toLocaleString('en-US')} tokens, resident for at least ${THRESHOLDS.largeResultMinRequests} requests.`,
    distribution: {
      unit: 'tokens',
      population: 'Each tool result, by the tokens it adds to context',
      threshold: THRESHOLDS.largeResultMinTokens,
    },
  },
  file_reread_unchanged: {
    label: 'File reread unchanged',
    action: 'Reuse the content already in context.',
    rule: `Read at least ${THRESHOLDS.rereadMinCount} times with no write between reads.`,
    distribution: null,
  },
  cache_rebuilt_mid_session: {
    label: 'Cache rebuilt mid-session',
    action: 'Avoid changing model, tools, or rules mid-session.',
    rule: `At least ${THRESHOLDS.cacheRebuildMinWriteTokens.toLocaleString('en-US')} tokens written, and cache reads under half the previous context.`,
    distribution: {
      unit: 'tokens',
      population: 'Each main-thread request, by tokens written to the cache',
      threshold: THRESHOLDS.cacheRebuildMinWriteTokens,
    },
  },
  heavy_initial_context: {
    label: 'Heavy initial context',
    action: 'Trim rules, memory, and tool listings.',
    rule: `Context in the first request at least ${THRESHOLDS.heavyInitialMinTokens.toLocaleString('en-US')} tokens, in a session with 2 or more requests.`,
    distribution: {
      unit: 'tokens',
      population: 'Each session, by context in its first request',
      threshold: THRESHOLDS.heavyInitialMinTokens,
    },
  },
  heavy_auxiliary_requests: {
    label: 'Heavy auxiliary requests',
    action: 'Review which subagents and background calls you need.',
    rule: `At least ${THRESHOLDS.auxiliaryMinShare * 100}% of a project’s tokens, with at least ${THRESHOLDS.auxiliaryMinRequests} requests.`,
    distribution: null,
  },
  verbose_hook_context: {
    label: 'Verbose hook context',
    action: 'Shorten the text the hook injects.',
    rule: `At least ${THRESHOLDS.hookMinRuns} runs, averaging ${THRESHOLDS.hookMinCharsPerRun.toLocaleString('en-US')} characters or more.`,
    distribution: {
      unit: 'chars',
      population: 'Each hook injection, by characters it adds',
      threshold: THRESHOLDS.hookMinCharsPerRun,
    },
  },
  prolonged_high_context: {
    label: 'Prolonged high context',
    action: 'Compact or start a new session earlier.',
    rule: `At least ${THRESHOLDS.highContextMinRequests} main-thread requests in a row, each with at least ${THRESHOLDS.highContextTokens.toLocaleString('en-US')} context tokens.`,
    distribution: {
      unit: 'tokens',
      population: 'Each main-thread request, by context tokens',
      threshold: THRESHOLDS.highContextTokens,
    },
  },
  repeated_tool_failure: {
    label: 'Repeated tool failure',
    action: 'Fix the cause instead of retrying.',
    rule: `At least ${THRESHOLDS.failureMinCount} failures of one tool in one prompt.`,
    distribution: null,
  },
};
