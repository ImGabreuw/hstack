'use client';

import type { ReactNode } from 'react';
import type { Graph } from '../../lib/graph-types.ts';
import { parseGraph } from '../../types.ts';
import { DataTable } from '../../components/data-table.tsx';
import {
  resourceData,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import type { CollectorMonitor } from '../../hooks/use-collector-monitor.ts';
import type { UsageFilters } from '../../lib/filters.ts';
import { Section } from '../shared/section.tsx';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { useExplorer } from '../shell/explorer-context.tsx';
import { projectNames, useUsage } from '../usage/use-usage.ts';

function formatClock(epochMs: number): string {
  return new Date(epochMs).toLocaleTimeString();
}

function formatUptime(totalSeconds: number): string {
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  return `${hours}h ${minutes}m ${totalSeconds % 60}s`;
}

function HealthStat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <article className="flex min-h-20 flex-col justify-between gap-2 rounded-lg border border-border bg-background p-3">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p className="text-lg font-semibold tabular-nums">{value}</p>
    </article>
  );
}

function CollectorHealth({ collector }: { collector: CollectorMonitor }) {
  const { snapshot, monitor } = collector;
  if (!snapshot)
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Checking collector…
      </p>
    );

  if (snapshot.status === 'disabled')
    return (
      <p className="text-sm text-muted-foreground">
        Telemetry is disabled (HARNESS_TELEMETRY=off). The collector is not
        expected to run.
      </p>
    );

  const up = snapshot.status === 'up';
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <span
          aria-hidden
          className={`size-2.5 rounded-full ${up ? 'bg-emerald-500' : 'bg-destructive'}`}
        />
        <span className="font-medium">{up ? 'Healthy' : 'Down'}</span>
        <span className="text-xs text-muted-foreground">
          checked {formatClock(snapshot.checkedAt)}
        </span>
        {!up && (
          <>
            <span className="text-xs text-destructive">{snapshot.reason}</span>
            <span className="text-xs text-muted-foreground">
              {monitor.failures} failed check{monitor.failures === 1 ? '' : 's'}{' '}
              in a row
            </span>
          </>
        )}
      </div>
      {up && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <HealthStat
            label="Uptime"
            value={formatUptime(snapshot.uptimeSeconds)}
          />
          <HealthStat
            label="Logs accepted / rejected"
            value={`${snapshot.logs.accepted} / ${snapshot.logs.rejected}`}
          />
          <HealthStat
            label="Metrics accepted / rejected"
            value={`${snapshot.metrics.accepted} / ${snapshot.metrics.rejected}`}
          />
          <HealthStat
            label="Database failures"
            value={snapshot.databaseFailures}
          />
        </div>
      )}
    </>
  );
}

function useGraph(): Graph | null {
  const { refreshKey } = useExplorer();
  const state = usePollingResource(
    '/api/graph',
    15_000,
    parseGraph,
    refreshKey,
    'Graph unavailable',
  );

  return resourceData(state);
}

export function DiagnosticsScreen({ filters }: { filters: UsageFilters }) {
  const { collector } = useExplorer();
  const graph = useGraph();
  const { usage, message } = useUsage(filters);
  const structuralFindings = (graph?.diagnostics ?? []).map(
    ({ file, message: findingMessage }) => ({ file, message: findingMessage }),
  );

  return (
    <>
      <UsageFilterBar
        filters={filters}
        projects={projectNames(usage)}
      />
      {message && (
        <p aria-live="polite" className="px-6 pt-3 text-sm text-chart-3">
          {message}
        </p>
      )}
      <div className="mx-auto max-w-350 p-4 lg:p-6">
        <h2 className="mb-4 text-xl font-semibold tracking-tight">
          Diagnostics
        </h2>
        <Section title="Collector health">
          <CollectorHealth collector={collector} />
        </Section>
        <Section title="Structural findings">
          <DataTable rows={structuralFindings} columns={['file', 'message']} />
        </Section>
        <Section title="Repeated activity">
          <p className="mb-3 text-xs text-muted-foreground">
            5+ repeated fingerprints per session warrant review. They do not
            prove waste.
          </p>
          <DataTable
            rows={usage?.diagnostics ?? []}
            columns={['component', 'kind', 'count']}
          />
        </Section>
        <Section title="Component observations">
          <DataTable
            rows={usage?.components ?? []}
            columns={['kind', 'component', 'status', 'count', 'duration']}
          />
        </Section>
      </div>
    </>
  );
}
