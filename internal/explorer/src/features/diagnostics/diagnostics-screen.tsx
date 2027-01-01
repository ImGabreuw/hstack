'use client';

import { useState } from 'react';
import type { DetectorName } from '@hstack/contracts/findings';
import type { Report, ReportDetector } from '@hstack/contracts/report';
import { Icon } from '../../components/ui/icon.tsx';
import type { UsageFilters } from '../../lib/filters.ts';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { projectNames, useUsage } from '../usage/use-usage.ts';
import { CollectorHealthPanel } from './collector-health-panel.tsx';
import { DetectorDetail } from './detector-detail.tsx';
import { byImpact, DetectorList } from './detector-list.tsx';
import { useReport } from './use-report.ts';

export function DiagnosticsScreen({ filters }: { filters: UsageFilters }) {
  const { report, message } = useReport(filters);
  const { usage } = useUsage(filters);
  const [picked, setPicked] = useState<DetectorName | null>(null);

  const ranked = [...(report?.detectors ?? [])].sort(byImpact);
  // Until the reader picks a check, the detail follows the top of the list.
  const current = ranked.find((d) => d.name === picked) ?? ranked[0];

  return (
    <>
      <UsageFilterBar filters={filters} projects={projectNames(usage)} />
      {message && (
        <p aria-live="polite" className="px-6 pt-3 text-sm text-warning">
          {message}
        </p>
      )}
      <div className="mx-auto max-w-350 p-4 lg:p-6">
        <Header report={report} ranked={ranked} />
        <CollectorHealthPanel />
        {!report && (
          <p className="text-sm text-muted-foreground" role="status">
            Loading…
          </p>
        )}
        {current && (
          <div className="grid items-start gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
            <DetectorList
              detectors={ranked}
              selected={current.name}
              onSelect={setPicked}
            />
            <DetectorDetail key={current.name} detector={current} />
          </div>
        )}
      </div>
    </>
  );
}

function Header({
  report,
  ranked,
}: {
  report: Report | null;
  ranked: ReportDetector[];
}) {
  const flagged = ranked.filter((d) => d.findings > 0).length;
  // A window with no findings and no samples reads as "no data", not as a pass.
  const hasData = ranked.some(
    (d) => d.findings > 0 || (d.histogram?.samples ?? 0) > 0,
  );

  return (
    <div className="mb-4 flex flex-wrap items-center gap-x-3 gap-y-1">
      <h2 className="text-xl font-semibold tracking-tight">Diagnostics</h2>
      {report && (
        <p className="flex items-center gap-1.5 text-sm" role="status">
          <Icon
            className={`size-4 ${flagged > 0 ? 'text-warning' : 'text-muted-foreground'}`}
            name={flagged > 0 ? 'alert' : hasData ? 'ok' : 'gauge'}
          />
          {flagged > 0
            ? `${flagged} of ${ranked.length} checks need attention`
            : hasData
              ? 'All checks pass'
              : 'No telemetry in this window'}
        </p>
      )}
      <p className="ml-auto text-xs text-muted-foreground">
        ≤ tokens: upper bound, not savings
      </p>
    </div>
  );
}
