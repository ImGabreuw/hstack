import { useMemo, useState } from 'react';
import {
  FlexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table';
import type { UsageRow } from '@hstack/contracts/usage';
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

function labelOf(column: string): string {
  return column.replaceAll('_', ' ');
}

// Columns named *_at hold epoch milliseconds. Rows keep the raw number so sorting compares instants, and only the cell formats it.
function isTimestamp(column: string): boolean {
  return column.endsWith('_at');
}

function formatCell(column: string, value: unknown): string {
  return isTimestamp(column) ? formatTimestamp(value) : fmt(value);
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
                        className="w-full justify-start font-normal"
                        onClick={() => onSelect(row.original)}
                        size="sm"
                        type="button"
                        variant="ghost"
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
      {rows.length === 0 && (
        <EmptyState>No observations for this filter.</EmptyState>
      )}
    </div>
  );
}
