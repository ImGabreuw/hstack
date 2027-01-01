'use client';

import { CopyField } from '../../components/copy-field.tsx';
import type { Counts } from '../../lib/collector-health.ts';
import { formatDuration } from '../../lib/session-timeline.ts';
import { fmt, formatTimestamp } from '../../types.ts';
import { MetricGrid, type Metric } from '../shared/metric-cards.tsx';
import { Section } from '../shared/section.tsx';
import { useExplorer } from '../shell/explorer-context.tsx';

// Shows "12 s ago" for recent arrivals and the clock time once it is over an hour old.
function lastReceived(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return formatTimestamp(at);
}

function signalMetric(label: string, counts: Counts, now: number): Metric {
  const rejected = counts.rejected > 0;
  const received =
    counts.lastAcceptedAt === null
      ? 'Nothing received'
      : `Last ${lastReceived(counts.lastAcceptedAt, now)}`;

  return {
    label,
    value: fmt(counts.accepted),
    note: rejected
      ? `${fmt(counts.rejected)} rejected · ${received}`
      : received,
    tone: rejected ? 'warning' : undefined,
  };
}

// The panel shows the collector since its last start. Counters reset on restart.
export function CollectorHealthPanel() {
  const { snapshot, monitor } = useExplorer().collector;

  if (!snapshot || snapshot.status === 'disabled') return null;

  if (snapshot.status === 'down')
    return (
      <Section
        title="Collector health"
        description={`Down: ${snapshot.reason}. Failed checks in a row: ${monitor.failures}.`}
      >
        <p className="mb-3 text-sm text-muted-foreground">
          A code error can leave the service running without listening, because
          it watches for file changes. Read the logs, fix the error, then
          restart. For macOS, see internal/collector/README.md.
        </p>
        <div className="grid gap-2 lg:grid-cols-2">
          <CopyField
            label="Logs command"
            value="journalctl --user -u hstack-collector -n 50 --no-pager"
          />
          <CopyField
            label="Restart command"
            value="systemctl --user restart hstack-collector"
          />
        </div>
      </Section>
    );

  const now = snapshot.checkedAt;
  return (
    <MetricGrid
      metrics={[
        {
          label: 'Collector uptime',
          value: formatDuration(snapshot.uptimeSeconds * 1000),
        },
        {
          label: 'Database failures',
          value: fmt(snapshot.databaseFailures),
          tone: snapshot.databaseFailures > 0 ? 'warning' : undefined,
        },
        signalMetric('Logs received', snapshot.logs, now),
        signalMetric('Metrics received', snapshot.metrics, now),
      ]}
    />
  );
}
