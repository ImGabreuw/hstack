'use client';

import { useRouter } from 'next/navigation';
import type { UsageRow } from '@hstack/contracts/usage';
import { rowText } from '../../types.ts';
import { DataTable } from '../../components/data-table.tsx';
import type { UsageFilters } from '../../lib/filters.ts';
import { Section } from '../shared/section.tsx';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { MetricCards } from '../usage/usage-screen.tsx';
import { projectNames, useUsage } from '../usage/use-usage.ts';

// Sessions without a title yet (the title is written after the first exchange) fall back to a short id.
function withSessionLabel(row: UsageRow): UsageRow {
  const title = rowText(row.title);
  const id = rowText(row.session_id);

  return { ...row, title: title || `Untitled · ${id.slice(0, 8)}` };
}

export function SessionsScreen({ filters }: { filters: UsageFilters }) {
  const router = useRouter();
  const { usage, message } = useUsage(filters);

  function openSession(row: UsageRow) {
    const sessionId = rowText(row.session_id);
    if (sessionId) router.push(`/sessions/${encodeURIComponent(sessionId)}`);
  }

  return (
    <>
      <UsageFilterBar filters={filters} projects={projectNames(usage)} />
      {message && (
        <p aria-live="polite" className="px-6 pt-3 text-sm text-chart-3">
          {message}
        </p>
      )}
      <div className="mx-auto max-w-350 p-4 lg:p-6">
        <h2 className="mb-4 text-xl font-semibold tracking-tight">
          Sessions and turns
        </h2>
        <MetricCards usage={usage} />
        <Section title="Sessions">
          <DataTable
            rows={(usage?.sessions ?? []).map(withSessionLabel)}
            columns={[
              'title',
              'project_id',
              'requests',
              'total',
              'last_recorded_at',
            ]}
            defaultSort="last_recorded_at"
            onSelect={openSession}
          />
        </Section>
        <Section
          title="Turns"
          description="A turn is one user prompt and everything Claude does in response, including tool calls, until it waits for the next prompt."
        >
          <DataTable
            rows={(usage?.turns ?? []).map(withSessionLabel)}
            columns={[
              'title',
              'turn_id',
              'requests',
              'total',
              'last_recorded_at',
            ]}
            defaultSort="last_recorded_at"
          />
        </Section>
        <Section title="Request timeline">
          <DataTable
            rows={usage?.timeline ?? []}
            columns={[
              'recorded_at',
              'model',
              'query_source',
              'skill_name',
              'input_tokens',
              'output_tokens',
              'cache_read_tokens',
            ]}
            defaultSort="recorded_at"
          />
        </Section>
        <Section title="Events">
          <DataTable
            rows={usage?.events ?? []}
            columns={[
              'recorded_at',
              'kind',
              'component',
              'status',
              'duration_ms',
            ]}
            defaultSort="recorded_at"
          />
        </Section>
      </div>
    </>
  );
}
