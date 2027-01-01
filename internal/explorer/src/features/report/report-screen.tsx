'use client';

import Link from 'next/link';
import { detectors, type DetectorName } from '@hstack/contracts/findings';
import type { ReportDetector, ReportFinding } from '@hstack/contracts/report';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import type { UsageFilters } from '../../lib/filters.ts';
import { fmt } from '../../types.ts';
import { Section } from '../shared/section.tsx';
import { UsageFilterBar } from '../shell/usage-filters.tsx';
import { projectNames, useUsage } from '../usage/use-usage.ts';
import { DistributionChart } from './distribution-chart.tsx';
import { useReport } from './use-report.ts';

function evidenceText(evidence: ReportFinding['evidence']): string {
  return Object.entries(evidence)
    .map(([key, value]) => `${key}: ${typeof value === 'number' ? fmt(value) : value}`)
    .join(', ');
}

function FindingsTable({ findings }: { findings: ReportFinding[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>Session</TableHead>
          <TableHead>Component</TableHead>
          <TableHead className="text-right">Occurrences</TableHead>
          <TableHead className="text-right">Estimated tokens</TableHead>
          <TableHead>Evidence</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {findings.map((finding) => (
          <TableRow key={finding.findingId}>
            <TableCell>
              {finding.sessionId ? (
                <Link
                  className="underline-offset-4 hover:underline"
                  href={`/sessions/${encodeURIComponent(finding.sessionId)}`}
                >
                  {finding.sessionTitle ?? finding.sessionId}
                </Link>
              ) : (
                '—'
              )}
            </TableCell>
            <TableCell>{finding.componentName ?? '—'}</TableCell>
            <TableCell className="text-right tabular-nums">{fmt(finding.occurrences)}</TableCell>
            <TableCell className="text-right tabular-nums">
              {finding.estimatedTokens === null ? 'No size in source' : fmt(finding.estimatedTokens)}
            </TableCell>
            <TableCell className="min-w-64 whitespace-normal break-words text-muted-foreground">
              {evidenceText(finding.evidence)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function DetectorSection({ detector }: { detector: ReportDetector }) {
  const info = detectors[detector.name as DetectorName];
  const sizeText =
    detector.estimatedTokens === null
      ? 'no estimate, since no finding has a size'
      : `${fmt(detector.estimatedTokens)} tokens, an upper bound and not a saving`;

  return (
    <Section title={info.label} description={info.indicates}>
      <p className="mb-3 text-sm">
        <span className="text-muted-foreground">Rule: </span>
        {info.rule}
      </p>
      <p className="mb-3 text-sm tabular-nums">
        {fmt(detector.findings)} {detector.findings === 1 ? 'finding' : 'findings'}, {sizeText}.
      </p>
      {info.distribution && detector.histogram && (
        <DistributionChart histogram={detector.histogram} distribution={info.distribution} />
      )}
      {detector.top.length > 0 && <FindingsTable findings={detector.top} />}
    </Section>
  );
}

export function ReportScreen({ filters }: { filters: UsageFilters }) {
  const { report, message } = useReport(filters);
  const { usage } = useUsage(filters);

  return (
    <>
      <UsageFilterBar filters={filters} projects={projectNames(usage)} />
      {message && (
        <p aria-live="polite" className="px-6 pt-3 text-sm text-chart-3">
          {message}
        </p>
      )}
      <div className="mx-auto max-w-350 p-4 lg:p-6">
        {!report && (
          <p className="pb-4 text-sm text-muted-foreground" role="status">
            Loading report…
          </p>
        )}
        <h2 className="mb-1 text-xl font-semibold tracking-tight">Report</h2>
        <p className="mb-4 text-sm text-muted-foreground">
          Optimization findings from the collected telemetry. Each rule is shown with its configured
          threshold. Where a rule measures a size, the histogram shows how often that size occurs, so
          you can judge whether the threshold fits your usage.
        </p>
        {report?.detectors.map((detector) => (
          <DetectorSection detector={detector} key={detector.name} />
        ))}
      </div>
    </>
  );
}
