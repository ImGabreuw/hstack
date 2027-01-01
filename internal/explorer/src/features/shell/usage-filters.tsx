'use client';

import { usePathname, useRouter } from 'next/navigation';
import { rangeDays, type UsageFilters } from '../../lib/filters.ts';
import { selectClass } from '../../components/ui/input.tsx';
import type { CollectorSnapshot } from '../../lib/collector-health.ts';
import type { ProjectOption } from '../usage/use-usage.ts';
import { useExplorer } from './explorer-context.tsx';

function CollectorStatus({ snapshot }: { snapshot: CollectorSnapshot | null }) {
  if (!snapshot) return <span role="status">Checking collector…</span>;

  if (snapshot.status === 'disabled') return <span>Telemetry disabled</span>;

  if (snapshot.status === 'down')
    return (
      <span className="flex items-center gap-2 text-destructive">
        <span aria-hidden className="size-2 rounded-full bg-destructive" />
        Collector down · {snapshot.reason}
      </span>
    );

  return (
    <span className="flex items-center gap-2">
      <span aria-hidden className="size-2 rounded-full bg-success" />
      Collector healthy
    </span>
  );
}

// Writes filters to the URL. The page re-renders from its search params, so this component holds no state.
export function UsageFilterBar({
  filters,
  projects,
}: {
  filters: UsageFilters;
  projects: ProjectOption[];
}) {
  const router = useRouter();
  const pathname = usePathname();
  const { collector } = useExplorer();

  function update(next: Partial<UsageFilters>) {
    const merged = { ...filters, ...next };
    const query = new URLSearchParams({ days: merged.days });
    if (merged.project) query.set('project', merged.project);
    router.replace(`${pathname}?${query.toString()}`, { scroll: false });
  }

  return (
    <section
      aria-label="Data filters"
      className="flex flex-wrap items-center gap-2 border-b border-border px-4 py-2.5 lg:gap-3 lg:px-6"
    >
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Range</span>
        <select
          className={selectClass}
          onChange={(event) =>
            update({ days: event.target.value as UsageFilters['days'] })
          }
          value={filters.days}
        >
          {rangeDays.map((days) => (
            <option key={days} value={days}>
              {days} days
            </option>
          ))}
        </select>
      </label>
      <label className="flex items-center gap-2 text-xs text-muted-foreground">
        <span>Project</span>
        <select
          className={`${selectClass} max-w-64`}
          onChange={(event) => update({ project: event.target.value })}
          value={filters.project}
        >
          <option value="">All projects</option>
          {projects.map((project) => (
            <option key={project.id} value={project.id}>
              {project.label}
            </option>
          ))}
        </select>
      </label>
      <div aria-live="polite" className="ml-auto text-xs text-muted-foreground">
        <CollectorStatus snapshot={collector.snapshot} />
      </div>
    </section>
  );
}
