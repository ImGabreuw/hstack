import { detectors } from '@hstack/contracts/findings';
import type { ReportDetector } from '@hstack/contracts/report';
import { Icon } from '../../components/ui/icon.tsx';
import { DistributionChart } from './distribution-chart.tsx';
import { FindingsTable } from './findings-table.tsx';

// The right pane: what the check recommends, its histogram, and the worst findings.
export function DetectorDetail({ detector }: { detector: ReportDetector }) {
  const info = detectors[detector.name];

  return (
    <section
      aria-label={info.label}
      className="min-w-0 rounded-lg border border-border bg-card p-4"
    >
      <h3 className="text-base font-semibold">{info.label}</h3>
      <p className="mt-1 text-sm">{info.action}</p>
      <p className="mt-1 mb-4 text-xs text-muted-foreground">
        Flags: {info.rule}
      </p>
      {info.distribution && detector.histogram && (
        <div className="mb-4">
          <DistributionChart
            histogram={detector.histogram}
            distribution={info.distribution}
          />
        </div>
      )}
      {detector.top.length > 0 ? (
        <FindingsTable findings={detector.top} />
      ) : (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <Icon className="size-4 text-success" name="ok" />
          Nothing found in this window.
        </p>
      )}
    </section>
  );
}
