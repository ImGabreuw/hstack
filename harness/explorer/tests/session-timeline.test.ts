import { expect, test } from 'bun:test';
import type {
  SessionActivity,
  SessionDetail,
} from '@harness/contracts/session';
import {
  attentionNotes,
  formatDuration,
  groupTimeline,
  isFlagged,
  timelineRows,
  timelineTree,
} from '../src/lib/session-timeline.ts';

function activity(
  overrides: Partial<SessionActivity> & Pick<SessionActivity, 'id'>,
): SessionActivity {
  return {
    kind: 'tool',
    name: 'Bash',
    detail: null,
    turnId: 'turn-1',
    status: 'success',
    startedAt: 0,
    endedAt: 0,
    durationMs: null,
    ...overrides,
  };
}

function detail(activities: SessionActivity[]): SessionDetail {
  return {
    sessionId: 's1',
    projectId: 'p1',
    title: 'Título',
    startedAt: 0,
    endedAt: 100,
    totals: { requests: 2, input: 10, output: 5 },
    turns: [
      {
        id: 'turn-1',
        startedAt: 0,
        endedAt: 100,
        requests: 2,
        input: 10,
        output: 5,
      },
    ],
    activities,
  };
}

test('activity goes to its turn, and an activity without a turn goes to the turn active at that time', () => {
  const session: SessionDetail = {
    ...detail([
      activity({ id: 'tool', startedAt: 5, endedAt: 9, durationMs: 4 }),
      activity({
        id: 'rule',
        kind: 'rule',
        turnId: null,
        startedAt: 3,
        endedAt: 3,
      }),
    ]),
    turns: [
      {
        id: 'turn-1',
        startedAt: 0,
        endedAt: 50,
        requests: 1,
        input: 1,
        output: 1,
      },
      {
        id: 'turn-2',
        startedAt: 60,
        endedAt: 100,
        requests: 1,
        input: 1,
        output: 1,
      },
    ],
  };

  const groups = groupTimeline(session);

  expect(groups.map((group) => group.turnNumber)).toEqual([1, 2]);
  expect(groups[0]!.activities.map((item) => item.id)).toEqual([
    'rule',
    'tool',
  ]);
  expect(groups[1]!.activities).toEqual([]);
});

test('instant activity before the first turn forms a lead group', () => {
  const session = detail([
    activity({
      id: 'rule',
      kind: 'rule',
      turnId: null,
      startedAt: -5,
      endedAt: -5,
    }),
  ]);

  const groups = groupTimeline(session);

  expect(groups[0]!.turnNumber).toBe(0);
  expect(groups[0]!.activities.map((item) => item.id)).toEqual(['rule']);
});

test('each activity is one table row, in turn order, with times measured from the session start', () => {
  const session = detail([
    activity({
      id: 'a',
      kind: 'agent',
      name: 'Explore',
      startedAt: 5,
      endedAt: 55,
      durationMs: 50,
    }),
    activity({
      id: 'b',
      kind: 'agent',
      name: 'Plan',
      startedAt: 15,
      endedAt: 45,
      durationMs: 30,
    }),
    activity({
      id: 'r',
      kind: 'rule',
      name: '/rules/x.md',
      turnId: null,
      startedAt: -5,
      endedAt: -5,
    }),
  ]);

  expect(timelineRows(groupTimeline(session), -5)).toEqual([
    {
      id: 'r',
      turnNumber: 0,
      kind: 'rule',
      name: '/rules/x.md',
      label: 'x.md',
      title: 'Rule · x.md',
      offsetMs: 0,
      durationMs: null,
      status: 'success',
    },
    {
      id: 'a',
      turnNumber: 1,
      kind: 'agent',
      name: 'Explore',
      label: 'Explore',
      title: 'Agent · Explore · 50 ms',
      offsetMs: 10,
      durationMs: 50,
      status: 'success',
    },
    {
      id: 'b',
      turnNumber: 1,
      kind: 'agent',
      name: 'Plan',
      label: 'Plan',
      title: 'Agent · Plan · 30 ms',
      offsetMs: 20,
      durationMs: 30,
      status: 'success',
    },
  ]);
});

test('only failed and blocked statuses are flagged', () => {
  expect(
    (['failure', 'blocked', 'success', 'info'] as const).map(isFlagged),
  ).toEqual([true, true, false, false]);
});

test('warns when a turn activates three or more skills, and stays quiet otherwise', () => {
  const skills = ['a', 'b', 'c'].map((id) =>
    activity({ id, kind: 'skill', startedAt: 1, endedAt: 1 }),
  );
  const heavy = detail(skills);
  const quiet = detail(skills.slice(0, 2));

  expect(attentionNotes(heavy, groupTimeline(heavy))).toEqual([
    {
      tone: 'warning',
      text: '1 turn activated 3+ skills at once. Each one adds context.',
    },
  ]);
  expect(attentionNotes(quiet, groupTimeline(quiet))).toEqual([]);
});

test('counts failed tools, compactions and blocked hooks as notes', () => {
  const session = detail([
    activity({ id: 'f', status: 'failure' }),
    activity({ id: 'c', kind: 'compaction', status: 'success' }),
    activity({ id: 'h', kind: 'hook', status: 'blocked' }),
  ]);

  expect(
    attentionNotes(session, groupTimeline(session)).map((note) => note.text),
  ).toEqual([
    'Context was compacted 1 time.',
    '1 tool call failed.',
    '1 action was blocked by hooks.',
  ]);
});

test('formats durations for a timeline bar', () => {
  expect(formatDuration(420)).toBe('420 ms');
  expect(formatDuration(3037)).toBe('3.0 s');
  expect(formatDuration(125_000)).toBe('2m 05s');
});

test('timelineTree puts each activity under its turn, with turns in order and activities in the given order', () => {
  const row = (id: string, turnNumber: number) => ({
    id,
    turnNumber,
    kind: 'tool' as const,
    name: 'Bash',
    label: 'Bash',
    title: '',
    offsetMs: 0,
    durationMs: null,
    status: 'success' as const,
  });

  expect(
    timelineTree([row('x', 2), row('a', 1), row('b', 1)]).map((turn) => [
      turn.id,
      turn.turnNumber,
      turn.subRows.map((item) => item.id),
    ]),
  ).toEqual([
    ['turn-1', 1, ['a', 'b']],
    ['turn-2', 2, ['x']],
  ]);
});
