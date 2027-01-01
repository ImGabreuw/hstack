import { useMemo, useState } from 'react';
import {
  FlexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import type { UsageRow } from '@hstack/contracts/usage';
import { formatDuration } from '../lib/session-timeline.ts';
import { fmt, formatTimestamp } from '../types.ts';
import {
  EmptyState,
  SortableHead,
  sortingFeatures,
  tableShellClass,
} from './data-table-parts.tsx';
import { Button } from './ui/button.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from './ui/table.tsx';

const features = tableFeatures(sortingFeatures);

type DataTableFeatures = typeof features;

type DataTableProps = {
  rows: UsageRow[];
  columns: string[];
  // Column to sort by, newest first, when the table opens. Without it, rows keep their incoming order.
  defaultSort?: string;
  onSelect?: (row: UsageRow) => void;
};

// Headers that the column name alone does not spell well.
const columnLabels: Record<string, string> = {
  agent_name: 'Agent',
  duration_ms: 'Duration',
  kind: 'Type',
  last_recorded_at: 'Last activity',
  prompt_id: 'Prompt ID',
  skill_name: 'Skill',
  total: 'Total tokens',
};

function labelOf(column: string): string {
  const words = column.replaceAll('_', ' ');
  return columnLabels[column] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

// Columns named *_at hold epoch milliseconds. Rows keep the raw number so sorting compares instants, and only the cell formats it.
function isTimestamp(column: string): boolean {
  return column.endsWith('_at');
}

function formatCell(column: string, value: unknown): string {
  if (isTimestamp(column)) return formatTimestamp(value);
  if (column === 'duration_ms' && typeof value === 'number')
    return formatDuration(value);

  return fmt(value);
}

export function DataTable({
  rows,
  columns,
  defaultSort,
  onSelect,
}: DataTableProps) {
  const firstColumn = columns[0];
  const label = columns.map(labelOf).join(', ');
  const [sorting, setSorting] = useState<SortingState>(() =>
    defaultSort ? [{ id: defaultSort, desc: true }] : [],
  );

  const columnDefs = useMemo(
    () =>
      columns.map(
        (column): ColumnDef<DataTableFeatures, UsageRow> => ({
          id: column,
          accessorFn: (row) => row[column],
          header: labelOf(column),
          cell: ({ getValue }) => formatCell(column, getValue()),
        }),
      ),
    [columns],
  );

  const table = useTable({
    features,
    data: rows,
    columns: columnDefs,
    state: { sorting },
    onSortingChange: setSorting,
  });

  return (
    <div className={`max-h-125 ${tableShellClass}`}>
      <Table aria-label={label}>
        <TableHeader className="sticky top-0 z-10 bg-secondary">
          {table.getHeaderGroups().map((headerGroup) => (
            <TableRow key={headerGroup.id}>
              {headerGroup.headers.map((header) => (
                <SortableHead
                  header={header}
                  key={header.id}
                  numeric={
                    !isTimestamp(header.id) &&
                    typeof rows[0]?.[header.id] === 'number'
                  }
                />
              ))}
            </TableRow>
          ))}
        </TableHeader>
        <TableBody>
          {table.getRowModel().rows.map((row) => (
            <TableRow key={row.id}>
              {row.getAllCells().map((cell) => {
                const value = row.original[cell.column.id];
                const isPrimary = onSelect && cell.column.id === firstColumn;

                return (
                  <TableCell
                    className={
                      typeof value === 'number' && !isTimestamp(cell.column.id)
                        ? 'text-right tabular-nums'
                        : undefined
                    }
                    key={cell.id}
                  >
                    {isPrimary ? (
                      <Button
                        aria-label={`Select ${fmt(value)}`}
                        className="h-auto p-0 font-normal"
                        onClick={() => onSelect(row.original)}
                        size="sm"
                        type="button"
                        variant="link"
                      >
                        <FlexRender cell={cell} />
                      </Button>
                    ) : (
                      <FlexRender cell={cell} />
                    )}
                  </TableCell>
                );
              })}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {rows.length === 0 && <EmptyState>No data in this window.</EmptyState>}
    </div>
  );
}
