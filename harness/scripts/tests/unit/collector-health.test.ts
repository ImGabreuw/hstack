import { describe, expect, test } from 'bun:test';
import {
  advance,
  idleMonitor,
  parseSnapshot,
  snapshotFromHealth,
  type CollectorSnapshot,
  type MonitorState,
} from '../../../explorer/src/lib/collector-health.ts';

const at = 1_000;
const down: CollectorSnapshot = { status: 'down', checkedAt: at, reason: 'x' };
const up: CollectorSnapshot = {
  status: 'up',
  checkedAt: at,
  uptimeSeconds: 5,
  logs: { accepted: 1, rejected: 0, lastAcceptedAt: null },
  metrics: { accepted: 0, rejected: 0, lastAcceptedAt: null },
  databaseFailures: 0,
};
const disabled: CollectorSnapshot = { status: 'disabled', checkedAt: at };

function run(snapshots: CollectorSnapshot[]) {
  let state: MonitorState = idleMonitor;
  return snapshots.map((snapshot) => {
    const result = advance(state, snapshot);
    state = result.state;
    return result.event;
  });
}

describe('consecutive failure alert', () => {
  test('stays silent for two failures and alerts on the third', () => {
    expect(run([down, down, down])).toEqual([null, null, 'down']);
  });

  test('alerts once per outage, not on every further failure', () => {
    expect(run([down, down, down, down, down])).toEqual([
      null,
      null,
      'down',
      null,
      null,
    ]);
  });

  test('a healthy check after an alert reports recovery', () => {
    expect(run([down, down, down, up])).toEqual([
      null,
      null,
      'down',
      'recovered',
    ]);
  });

  test('a healthy check before the threshold resets the count', () => {
    expect(run([down, down, up, down, down])).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  test('a new outage after recovery alerts again', () => {
    expect(run([down, down, down, up, down, down, down])).toEqual([
      null,
      null,
      'down',
      'recovered',
      null,
      null,
      'down',
    ]);
  });

  test('disabled telemetry is not a failure, and clears an open alert', () => {
    expect(run([down, down, down, disabled])).toEqual([
      null,
      null,
      'down',
      'cleared',
    ]);
    expect(run([down, down, disabled, down, down])).toEqual([
      null,
      null,
      null,
      null,
      null,
    ]);
  });

  test('the failure count reflects the checks since the last healthy one', () => {
    let state: MonitorState = idleMonitor;
    const counts = [down, down, down].map((snapshot) => {
      state = advance(state, snapshot).state;
      return state.failures;
    });
    expect(counts).toEqual([1, 2, 3]);
  });
});

describe('snapshotFromHealth', () => {
  test('a collector /health response with ok:true is up with its counters', () => {
    const snapshot = snapshotFromHealth(
      {
        ok: true,
        uptimeSeconds: 42,
        logs: { accepted: 7, rejected: 1, lastAcceptedAt: 99 },
        metrics: { accepted: 3, rejected: 0, lastAcceptedAt: null },
        databaseFailures: 2,
      },
      at,
    );
    expect(snapshot).toEqual({
      status: 'up',
      checkedAt: at,
      uptimeSeconds: 42,
      logs: { accepted: 7, rejected: 1, lastAcceptedAt: 99 },
      metrics: { accepted: 3, rejected: 0, lastAcceptedAt: null },
      databaseFailures: 2,
    });
  });

  test('a response that is not the collector health shape is down, not up', () => {
    expect(snapshotFromHealth({ ok: true }, at).status).toBe('down');
    expect(snapshotFromHealth(null, at).status).toBe('down');
  });
});

describe('parseSnapshot', () => {
  test('round-trips an up snapshot as sent by the Explorer API', () => {
    expect(parseSnapshot(JSON.parse(JSON.stringify(up)))).toEqual(up);
  });

  test('an up payload with missing counters is reported down, not trusted', () => {
    expect(parseSnapshot({ status: 'up', checkedAt: at }).status).toBe('down');
  });

  test('a down payload keeps its reason', () => {
    expect(parseSnapshot(down)).toEqual(down);
  });
});
