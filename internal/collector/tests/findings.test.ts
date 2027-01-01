import { expect, test } from 'bun:test';
import {
  cacheRebuiltMidSession,
  fileRereadUnchanged,
  heavyAuxiliaryRequests,
  heavyInitialContext,
  largeToolResultKept,
  listedNeverInvoked,
  prolongedHighContext,
  repeatedToolFailure,
  verboseHookContext,
} from '../src/usage/findings.ts';

test('a skill listed in five sessions and never invoked is flagged with the listing cost of its requests', () => {
  // 400 chars is 167 tokens. Ten requests per thread make 1,670 tokens per session, and five sessions make 8,350.
  const listings = ['a', 'b', 'c', 'd', 'e'].map((session) => ({
    componentId: 7,
    kind: 'skill',
    name: 'dataviz',
    sessionId: session,
    listingChars: 400,
    requests: 10,
    listedAt: 1000,
  }));
  const findings = listedNeverInvoked(listings, new Map());

  expect(findings).toEqual([
    {
      detector: 'listed_never_invoked',
      key: '7',
      scope: 'component',
      sessionId: null,
      componentId: 7,
      projectId: null,
      windowStart: 1000,
      windowEnd: 1000,
      occurrences: 5,
      estimatedTokens: 8350,
      evidence: { name: 'dataviz', kind: 'skill', sessions: 5 },
    },
  ]);
});

test('a listed skill is not flagged when it was invoked, listed in fewer than five sessions, or has no size', () => {
  const listing = (session: string, chars: number | null) => ({
    componentId: 7,
    kind: 'skill',
    name: 'dataviz',
    sessionId: session,
    listingChars: chars,
    requests: 10,
    listedAt: 1000,
  });
  const fiveSessions = ['a', 'b', 'c', 'd', 'e'].map((s) => listing(s, 400));

  expect(listedNeverInvoked(fiveSessions, new Map([[7, 1]]))).toEqual([]);
  expect(listedNeverInvoked(fiveSessions.slice(0, 4), new Map())).toEqual([]);
  const unsized = ['a', 'b', 'c', 'd', 'e'].map((s) => listing(s, null));
  expect(listedNeverInvoked(unsized, new Map())[0]?.estimatedTokens).toBeNull();
});

test('a tool result kept for twenty-one requests is flagged, and the cost counts requests after the first', () => {
  const item = (attributedTokens: number, requests: number) => ({
    itemId: 1,
    sessionId: 's1',
    toolName: 'Read',
    attributedTokens,
    requests,
    firstAt: 10,
    lastAt: 20,
  });

  const [finding] = largeToolResultKept([item(6000, 21)]);
  expect(finding).toMatchObject({
    detector: 'large_tool_result_kept',
    key: '1',
    sessionId: 's1',
    estimatedTokens: 120000,
    evidence: { tool: 'Read', resultTokens: 6000, requests: 21 },
  });
  expect(largeToolResultKept([item(4999, 21)])).toEqual([]);
  expect(largeToolResultKept([item(6000, 19)])).toEqual([]);
});

test('a file read again with no write in between is flagged, and a write resets the count', () => {
  const access = (
    access: 'read' | 'write',
    occurredAt: number,
    resultChars: number,
  ) => ({ sessionId: 's1', resourceId: 9, locator: '/w/a.ts', access, occurredAt, resultChars });

  // Reads at 1 and 2 (the second is a reread of 240 chars). Write at 3. Reads at 4, 5, 6 (5 and 6 are rereads of 120 chars each).
  const findings = fileRereadUnchanged([
    access('read', 1, 240),
    access('read', 2, 240),
    access('write', 3, 0),
    access('read', 4, 120),
    access('read', 5, 120),
    access('read', 6, 120),
  ]);

  expect(findings).toEqual([
    {
      detector: 'file_reread_unchanged',
      key: 's1:9',
      scope: 'session',
      sessionId: 's1',
      componentId: null,
      projectId: null,
      windowStart: 1,
      windowEnd: 6,
      occurrences: 3,
      estimatedTokens: 200,
      evidence: { file: '/w/a.ts', reads: 5, rereads: 3 },
    },
  ]);
  expect(
    fileRereadUnchanged([access('read', 1, 240), access('write', 2, 0), access('read', 3, 240)]),
  ).toEqual([]);
});

test('a file read only with unknown size keeps a null estimate', () => {
  const [finding] = fileRereadUnchanged([
    { sessionId: 's1', resourceId: 9, locator: '/w/a.png', access: 'read', occurredAt: 1, resultChars: 0 },
    { sessionId: 's1', resourceId: 9, locator: '/w/a.png', access: 'read', occurredAt: 2, resultChars: 0 },
    { sessionId: 's1', resourceId: 9, locator: '/w/a.png', access: 'read', occurredAt: 3, resultChars: 0 },
  ]);
  expect(finding?.estimatedTokens).toBeNull();
});

const request = (
  requestId: string,
  threadId: string,
  cacheReadTokens: number,
  cacheWriteTokens: number,
  contextTokens: number,
) => ({ requestId, sessionId: 's1', threadId, cacheReadTokens, cacheWriteTokens, contextTokens, occurredAt: 50 });

test('a request that rewrites most of the previous context is flagged as a cache rebuild', () => {
  const findings = cacheRebuiltMidSession([
    request('r1', 'main', 0, 20000, 100000),
    // Reads of 10,000 are under half of the previous 100,000 context, and 50,000 tokens were written again.
    request('r2', 'main', 10000, 50000, 60000),
  ]);

  expect(findings).toMatchObject([
    {
      detector: 'cache_rebuilt_mid_session',
      key: 'r2',
      estimatedTokens: 50000,
      evidence: { previousContextTokens: 100000, cacheReadTokens: 10000, cacheWriteTokens: 50000 },
    },
  ]);
});

test('a cache rebuild is not flagged when reads stay above half, writes are small, or the thread changes', () => {
  expect(
    cacheRebuiltMidSession([request('r1', 'main', 0, 20000, 100000), request('r2', 'main', 60000, 50000, 120000)]),
  ).toEqual([]);
  expect(
    cacheRebuiltMidSession([request('r1', 'main', 0, 20000, 100000), request('r2', 'main', 10000, 5000, 20000)]),
  ).toEqual([]);
  expect(
    cacheRebuiltMidSession([request('r1', 'main', 0, 20000, 100000), request('r2', 'other', 10000, 50000, 60000)]),
  ).toEqual([]);
});

test('a session whose first request carried sixty thousand tokens is flagged, and the cost is every later request', () => {
  const session = (baselineContextTokens: number, requests: number) => ({
    sessionId: 's1',
    baselineContextTokens,
    requests,
    startedAt: 1,
    lastAt: 9,
  });

  expect(heavyInitialContext([session(70000, 3)])).toMatchObject([
    { detector: 'heavy_initial_context', key: 's1', estimatedTokens: 140000, evidence: { baselineTokens: 70000, requests: 3 } },
  ]);
  expect(heavyInitialContext([session(59999, 3)])).toEqual([]);
  expect(heavyInitialContext([session(70000, 1)])).toEqual([]);
});

test('auxiliary requests are flagged when they take a quarter of a project tokens', () => {
  const row = (projectId: number, queryClass: string, requests: number, tokens: number) => ({
    projectId,
    queryClass,
    requests,
    tokens,
    firstAt: 5,
    lastAt: 15,
  });
  const findings = heavyAuxiliaryRequests([
    row(1, 'main', 50, 700),
    row(1, 'auxiliary', 25, 300),
    row(2, 'main', 50, 900),
    row(2, 'auxiliary', 25, 100),
    row(3, 'main', 50, 500),
    row(3, 'auxiliary', 5, 500),
  ]);

  expect(findings).toEqual([
    {
      detector: 'heavy_auxiliary_requests',
      key: '1',
      scope: 'project',
      sessionId: null,
      componentId: null,
      projectId: 1,
      windowStart: 5,
      windowEnd: 15,
      occurrences: 25,
      estimatedTokens: 300,
      evidence: { sharePercent: 30, totalTokens: 1000 },
    },
  ]);
});

test('a hook that injects about a thousand characters per run is flagged with its extra tokens', () => {
  const hook = (runs: number, injectedChars: number) => ({
    componentId: 4,
    name: 'SessionStart',
    runs,
    injectedChars,
    extraTokens: 925,
    firstAt: 1,
    lastAt: 2,
  });

  expect(verboseHookContext([hook(5, 5000)])).toMatchObject([
    { detector: 'verbose_hook_context', key: '4', occurrences: 5, estimatedTokens: 925, evidence: { name: 'SessionStart', averageChars: 1000 } },
  ]);
  expect(verboseHookContext([hook(4, 4000)])).toEqual([]);
  expect(verboseHookContext([hook(5, 4995)])).toEqual([]);
});

test('ten requests in a row above 150,000 tokens are flagged, and the excess counts', () => {
  const run = (count: number, start: number, context: number, thread = 'main') =>
    Array.from({ length: count }, (_, index) => request(`${start + index}`, thread, 0, 0, context));

  expect(prolongedHighContext(run(10, 1, 160000))).toMatchObject([
    { detector: 'prolonged_high_context', key: '1', occurrences: 10, estimatedTokens: 100000, evidence: { requests: 10, peakContextTokens: 160000 } },
  ]);
  expect(prolongedHighContext(run(9, 1, 160000))).toEqual([]);
  // Six high requests, one low request, six high requests: no run of ten.
  expect(
    prolongedHighContext([...run(6, 1, 160000), request('low', 'main', 0, 0, 100000), ...run(6, 20, 160000)]),
  ).toEqual([]);
});

test('a tool that fails three times in one prompt is flagged with the tokens of its failure output', () => {
  const failures = (count: number) => ({
    sessionId: 's1',
    promptId: 'p1',
    toolComponentId: 2,
    toolName: 'Bash',
    failures: count,
    failedResultChars: 720,
    firstAt: 1,
    lastAt: 3,
  });

  expect(repeatedToolFailure([failures(3)])).toMatchObject([
    { detector: 'repeated_tool_failure', key: 'p1:2', componentId: 2, occurrences: 3, estimatedTokens: 300, evidence: { tool: 'Bash', failures: 3, prompt: 'p1' } },
  ]);
  expect(repeatedToolFailure([failures(2)])).toEqual([]);
});
