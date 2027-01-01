'use client';

import { useState } from 'react';
import type { DetectorName } from '@hstack/contracts/findings';
import type { Report, ReportDetector } from '@hstack/contracts/report';
import { Icon } from '../../components/ui/icon.tsx';
import type { UsageFilters } from '../../lib/filters.ts';
import { PageHeader, PageNotice, pageClass } from '../shared/page.tsx';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { projectOptions, useUsage } from '../usage/use-usage.ts';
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
      <UsageFilterBar filters={filters} projects={projectOptions(usage)} />
      <PageNotice message={message} />
      <div className={pageClass}>
        <Header report={report} ranked={ranked} />
        <CollectorHealthPanel />
        {!report && (
          <p className="pb-4 text-sm text-muted-foreground" role="status">
            Loading telemetry…
          </p>
        )}
        {current && (
          <div className="grid items-start gap-4 lg:grid-cols-[19rem_minmax(0,1fr)]">
            <DetectorList
              detectors={ranked}
              selected={current.name}
              onSelect={setPicked}
            />
            <div className="min-w-0">
              <DetectorDetail key={current.name} detector={current} />
            </div>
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
    <PageHeader title="Diagnostics">
      {report && (
        <p className="flex items-center gap-1.5 text-sm" role="status">
          <Icon
            className={`size-4 ${flagged > 0 || hasData ? 'text-primary' : 'text-muted-foreground'}`}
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
    </PageHeader>
  );
}
