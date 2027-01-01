import Link from 'next/link';
import type { ReportFinding } from '@hstack/contracts/report';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import { tableShellClass } from '../../components/data-table-parts.tsx';
import { fmt } from '../../types.ts';
import { compact, evidenceLabel } from './format.ts';

function Evidence({ evidence }: { evidence: ReportFinding['evidence'] }) {
  return (
    <ul className="flex flex-wrap gap-1">
      {Object.entries(evidence).map(([key, value]) => (
        <li key={key} className="rounded-md bg-muted px-1.5 py-0.5 text-xs">
          <span className="text-muted-foreground">{evidenceLabel(key)} </span>
          <span className="tabular-nums">
            {typeof value === 'number' ? fmt(value) : value}
          </span>
        </li>
      ))}
    </ul>
  );
}

// Columns with no value in any row are left out, so the table stays short.
export function FindingsTable({ findings }: { findings: ReportFinding[] }) {
  const hasSession = findings.some((finding) => finding.sessionId !== null);
  const hasComponent = findings.some(
    (finding) => finding.componentName !== null,
  );
  const hasTokens = findings.some(
    (finding) => finding.estimatedTokens !== null,
  );

  return (
    <div className={tableShellClass}>
      <Table>
        <TableHeader className="bg-secondary">
          <TableRow>
            {hasSession && <TableHead>Session</TableHead>}
            {hasComponent && <TableHead>Component</TableHead>}
            <TableHead className="text-right">Times</TableHead>
            {hasTokens && <TableHead className="text-right">Tokens</TableHead>}
            <TableHead>Evidence</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {findings.map((finding) => (
            <TableRow key={finding.findingId}>
              {hasSession && (
                <TableCell className="max-w-64 truncate">
                  <SessionLink finding={finding} />
                </TableCell>
              )}
              {hasComponent && (
                <TableCell>{finding.componentName ?? '—'}</TableCell>
              )}
              <TableCell className="text-right tabular-nums">
                {fmt(finding.occurrences)}
              </TableCell>
              {hasTokens && (
                <TableCell className="text-right tabular-nums">
                  {finding.estimatedTokens === null
                    ? '—'
                    : compact(finding.estimatedTokens)}
                </TableCell>
              )}
              <TableCell className="min-w-56 whitespace-normal">
                <Evidence evidence={finding.evidence} />
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

function SessionLink({ finding }: { finding: ReportFinding }) {
  if (!finding.sessionId) return '—';

  return (
    <Link
      className="text-primary underline-offset-4 hover:underline"
      href={`/sessions/${encodeURIComponent(finding.sessionId)}`}
      title={finding.sessionTitle ?? finding.sessionId}
    >
      {finding.sessionTitle ?? finding.sessionId}
    </Link>
  );
}
