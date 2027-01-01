'use client';

import { CopyField } from '../../components/copy-field.tsx';
import type { Counts } from '../../lib/collector-health.ts';
import { formatDuration } from '../../lib/session-timeline.ts';
import { fmt, formatTimestamp } from '../../types.ts';
import { Section } from '../shared/section.tsx';
import { useExplorer } from '../shell/explorer-context.tsx';

function Stat({
  label,
  value,
  note,
  tone,
}: {
  label: string;
  value: string;
  note?: string;
  tone?: 'warning' | undefined;
}) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd
        className={`text-2xl font-semibold tabular-nums ${tone === 'warning' ? 'text-warning' : ''}`}
      >
        {value}
      </dd>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
    </div>
  );
}

// Shows "12 s ago" for recent arrivals and the clock time once it is over an hour old.
function lastReceived(at: number | null, now: number): string {
  if (at === null) return 'Nothing yet';
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 60) return `${seconds} s ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  return formatTimestamp(at);
}

function signalStat(label: string, counts: Counts, now: number) {
  const rejected = counts.rejected > 0;
  return (
    <Stat
      label={label}
      value={fmt(counts.accepted)}
      note={
        rejected
          ? `${fmt(counts.rejected)} rejected · ${lastReceived(counts.lastAcceptedAt, now)}`
          : `Last ${lastReceived(counts.lastAcceptedAt, now).toLowerCase()}`
      }
      tone={rejected ? 'warning' : undefined}
    />
  );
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
    <Section title="Collector health">
      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat
          label="Uptime"
          value={formatDuration(snapshot.uptimeSeconds * 1000)}
        />
        <Stat
          label="Database failures"
          value={fmt(snapshot.databaseFailures)}
          tone={snapshot.databaseFailures > 0 ? 'warning' : undefined}
        />
        {signalStat('Logs received', snapshot.logs, now)}
        {signalStat('Metrics received', snapshot.metrics, now)}
      </dl>
    </Section>
  );
}
