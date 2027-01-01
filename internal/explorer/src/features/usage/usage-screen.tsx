'use client';

import type { Usage } from '@hstack/contracts/usage';
import { fmt, formatTimestamp } from '../../types.ts';
import { DataTable } from '../../components/data-table.tsx';
import type { UsageFilters } from '../../lib/filters.ts';
import { Section } from '../shared/section.tsx';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { projectNames, useUsage } from './use-usage.ts';

type TokenCategory = { key: string; label: string; color: string };

// Keys are native metric dimensions. Token totals come from metrics, the authoritative source.
const tokenCategories: TokenCategory[] = [
  { key: 'input', label: 'Input', color: 'var(--chart-1)' },
  { key: 'output', label: 'Output', color: 'var(--chart-2)' },
  { key: 'cacheCreation', label: 'Cache write', color: 'var(--chart-3)' },
  { key: 'cacheRead', label: 'Cache read', color: 'var(--chart-4)' },
];

type MetricTotals = Record<string, number> & { total: number };

function metricTotals(usage: Usage | null): MetricTotals {
  const totals: Record<string, number> = {};
  for (const category of tokenCategories) {
    const row = usage?.metricTokens.find(
      (item) => item.dimension === category.key,
    );
    const value = Number(row?.total ?? 0);
    totals[category.key] = Number.isFinite(value) ? value : 0;
  }
  const total = tokenCategories.reduce(
    (sum, category) => sum + totals[category.key]!,
    0,
  );
  return { ...totals, total };
}

function cacheReadShare(totals: MetricTotals): string {
  const denominator = totals.input! + totals.cacheCreation! + totals.cacheRead!;
  if (denominator <= 0) return '—';

  return `${Math.round((totals.cacheRead! / denominator) * 100)}%`;
}

export function MetricCards({ usage }: { usage: Usage | null }) {
  const totals = metricTotals(usage);
  const metrics = [
    { label: 'Tokens processed', value: totals.total },
    { label: 'Model requests', value: usage?.totals?.requests },
    { label: 'Cache read share', value: cacheReadShare(totals) },
    { label: 'Incomplete requests', value: usage?.totals?.incomplete },
  ];

  return (
    <div className="mb-5 grid grid-cols-2 gap-3 lg:grid-cols-5">
      {metrics.map((metric) => (
        <article
          className="flex min-h-24 flex-col justify-between gap-2 rounded-lg border border-border bg-card p-4"
          key={metric.label}
        >
          <p className="text-xs text-muted-foreground">{metric.label}</p>
          <p className="text-2xl font-semibold tabular-nums">
            {fmt(metric.value)}
          </p>
        </article>
      ))}
    </div>
  );
}

function tokenPercentage(value: unknown, total: unknown): number {
  const parsedTotal = Number(total ?? 0);
  if (!Number.isFinite(parsedTotal) || parsedTotal <= 0) return 0;

  const parsedValue = Number(value ?? 0);
  if (!Number.isFinite(parsedValue) || parsedValue <= 0) return 0;

  return Math.min(100, (parsedValue / parsedTotal) * 100);
}

function CollectorSection({ usage }: { usage: Usage | null }) {
  const receipts: [string, number | null | undefined][] = [
    ['Requests (OTel)', usage?.collector.requestsLastAt],
    ['Metrics', usage?.collector.metricsLastAt],
    ['Transcripts', usage?.collector.transcriptLastAt],
  ];

  return (
    <Section title="Latest data">
      <dl className="space-y-2 text-sm">
        {receipts.map(([label, at]) => (
          <div className="flex justify-between" key={label}>
            <dt className="text-secondary-foreground">{label}</dt>
            <dd className="tabular-nums">
              {at ? formatTimestamp(at) : 'Nothing received'}
            </dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">
        Missing periods are unknown, not zero. Metrics export every 60 seconds,
        so totals can lag by up to one minute.
      </p>
    </Section>
  );
}

function TokenBreakdown({ usage }: { usage: Usage | null }) {
  const totals = metricTotals(usage);

  return (
    <Section title="Token categories">
      <div className="space-y-4">
        {tokenCategories.map((category) => (
          <div
            className="grid grid-cols-[minmax(90px,120px)_minmax(0,1fr)_100px] items-center gap-3"
            key={category.key}
          >
            <span className="text-sm text-secondary-foreground">
              {category.label}
            </span>
            <div
              aria-label={`${category.label}: ${fmt(totals?.[category.key])}`}
              className="h-2.5 overflow-hidden rounded-full bg-muted"
              role="meter"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={tokenPercentage(
                totals?.[category.key],
                totals?.total,
              )}
            >
              <span
                className="block h-full rounded-full"
                style={{
                  width: `${tokenPercentage(totals?.[category.key], totals?.total)}%`,
                  backgroundColor: category.color,
                }}
              />
            </div>
            <strong className="text-right text-sm tabular-nums">
              {fmt(totals?.[category.key])}
            </strong>
          </div>
        ))}
      </div>
    </Section>
  );
}

export function UsageScreen({ filters }: { filters: UsageFilters }) {
  const { usage, message } = useUsage(filters);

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
        {!usage && (
          <p className="pb-4 text-sm text-muted-foreground" role="status">
            Loading telemetry…
          </p>
        )}
        <h2 className="mb-4 text-xl font-semibold tracking-tight">
          Token usage
        </h2>
        <MetricCards usage={usage} />
        <TokenBreakdown usage={usage} />
        <CollectorSection usage={usage} />
        <Section title="Skill usage">
          <DataTable
            rows={usage?.skills ?? []}
            columns={[
              'skill_name',
              'invocations',
              'by_user',
              'sessions',
              'carried_tokens',
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">
            Invocations from transcripts. Carried tokens are the context a skill
            body kept loaded across requests. Requests are not linked to a skill,
            so this is context cost, not the requests a skill made.
          </p>
        </Section>
        <Section title="Rules loaded">
          <DataTable
            rows={usage?.rules ?? []}
            columns={['rule', 'loads']}
          />
          <p className="mt-3 text-xs text-muted-foreground">
            Instruction files Claude Code loaded into context, counted once per
            load.
          </p>
        </Section>
        <Section title="Agent usage">
          <DataTable
            rows={usage?.agents ?? []}
            columns={[
              'agent_name',
              'requests',
              'input',
              'output',
              'cache_write',
              'cache_read',
              'total',
            ]}
          />
          <p className="mt-3 text-xs text-muted-foreground">
            Requests made by subagents, grouped by agent name. Requests outside
            a subagent show as "outside any agent".
          </p>
        </Section>
        <Section title="Models and effort">
          <DataTable
            rows={usage?.models ?? []}
            columns={['model', 'effort', 'requests', 'total']}
          />
        </Section>
      </div>
    </>
  );
}
