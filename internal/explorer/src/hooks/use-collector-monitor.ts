'use client';

import { useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  advance,
  CONSECUTIVE_FAILURES_BEFORE_ALERT,
  down,
  idleMonitor,
  parseSnapshot,
  type CollectorSnapshot,
  type MonitorEvent,
  type MonitorState,
} from '../lib/collector-health.ts';

const ALERT_ID = 'collector-down';

export type CollectorMonitor = {
  snapshot: CollectorSnapshot | null;
  monitor: MonitorState;
};

async function fetchSnapshot(): Promise<CollectorSnapshot> {
  const checkedAt = Date.now();
  try {
    const response = await fetch('/api/collector-health', {
      cache: 'no-store',
      signal: AbortSignal.timeout(3_000),
    });
    if (!response.ok)
      return down(checkedAt, `Explorer API returned HTTP ${response.status}`);

    return parseSnapshot(await response.json());
  } catch {
    return down(checkedAt, 'Explorer API unreachable');
  }
}

function notify(event: MonitorEvent, snapshot: CollectorSnapshot): void {
  if (event === 'down' && snapshot.status === 'down') {
    toast.error('Collector is down', {
      id: ALERT_ID,
      description: `${CONSECUTIVE_FAILURES_BEFORE_ALERT} failed checks in a row: ${snapshot.reason}. See internal/collector/README.md to read the logs.`,
      duration: Number.POSITIVE_INFINITY,
    });
  }
  if (event === 'recovered') {
    toast.dismiss(ALERT_ID);
    toast.success('Collector is healthy again');
  }
  if (event === 'cleared') toast.dismiss(ALERT_ID);
}

// Polls the collector through the Explorer API and alerts once per outage.
export function useCollectorMonitor(intervalMs = 3_000): CollectorMonitor {
  const [state, setState] = useState<CollectorMonitor>({
    snapshot: null,
    monitor: idleMonitor,
  });
  const monitorRef = useRef<MonitorState>(idleMonitor);

  useEffect(() => {
    let active = true;

    async function check() {
      const snapshot = await fetchSnapshot();
      if (!active) return;

      const next = advance(monitorRef.current, snapshot);
      monitorRef.current = next.state;
      setState({ snapshot, monitor: next.state });
      notify(next.event, snapshot);
    }

    void check();
    const timer = setInterval(() => void check(), intervalMs);

    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [intervalMs]);

  return state;
}
