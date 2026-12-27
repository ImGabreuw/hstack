import { useMemo } from 'react';
import {
  FlexRender,
  tableFeatures,
  useTable,
  type ColumnDef,
} from '@tanstack/react-table';
import type { UsageRow } from '@harness/contracts/usage';
import { fmt } from '../types.ts';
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
  onSelect?: (row: UsageRow) => void;
};

function labelOf(column: string): string {
  return column.replaceAll('_', ' ');
}

export function DataTable({ rows, columns, onSelect }: DataTableProps) {
  const firstColumn = columns[0];
  const label = columns.map(labelOf).join(', ');

  const columnDefs = useMemo(
    () =>
      columns.map(
        (column): ColumnDef<DataTableFeatures, UsageRow> => ({
          id: column,
          accessorFn: (row) => row[column],
          header: labelOf(column),
          cell: ({ getValue }) => fmt(getValue()),
        }),
      ),
    [columns],
  );

  const table = useTable({ features, data: rows, columns: columnDefs });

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
                  numeric={typeof rows[0]?.[header.id] === 'number'}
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
                      typeof value === 'number'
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
