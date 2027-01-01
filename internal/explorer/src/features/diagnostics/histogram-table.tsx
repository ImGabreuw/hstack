import type { Histogram } from '@hstack/contracts/report';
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
import { compact } from './format.ts';
import type { HistogramRow } from './histogram-rows.ts';

export function HistogramTable({
  rows,
  histogram,
  unit,
}: {
  rows: HistogramRow[];
  histogram: Histogram;
  unit: string;
}) {
  return (
    <details className="mt-2 text-sm">
      <summary className="cursor-pointer text-muted-foreground">
        Data table
      </summary>
      <div className={`mt-2 ${tableShellClass}`}>
        <Table>
          <TableHeader className="bg-secondary">
            <TableRow>
              <TableHead>Range ({unit})</TableHead>
              <TableHead className="text-right">Samples</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.range}>
                <TableCell className="tabular-nums">{row.range}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {fmt(row.count)}
                </TableCell>
              </TableRow>
            ))}
            {histogram.overflow > 0 && (
              <TableRow>
                <TableCell className="tabular-nums">
                  Above {compact(histogram.axisMax)}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {fmt(histogram.overflow)}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    </details>
  );
}
