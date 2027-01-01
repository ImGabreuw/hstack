import {
  createSortedRowModel,
  FlexRender,
  rowSortingFeature,
  type Column_RowSorting,
  type Header,
  type RowData,
} from '@tanstack/react-table';
import type { ReactNode } from 'react';
import { selectClass } from './ui/input.tsx';
import { Button } from './ui/button.tsx';
import { TableHead } from './ui/table.tsx';

// Every table in the app sorts, so the sorting feature set lives here. A table spreads it into its own tableFeatures().
export const sortingFeatures = {
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
};

export type SortingFeatures = typeof sortingFeatures;

export const tableShellClass = 'overflow-auto rounded-md border border-border';

const sortMarks = { asc: ' ↑', desc: ' ↓' } as const;

// The column is typed with its sorting API, so the sort methods resolve for any table that spreads sortingFeatures.
type SortableHeader<
  TFeatures extends SortingFeatures,
  TData extends RowData,
> = Header<TFeatures, TData, unknown> & {
  column: Column_RowSorting<TFeatures, TData>;
};

export function SortableHead<
  TFeatures extends SortingFeatures,
  TData extends RowData,
>({
  header,
  numeric = false,
}: {
  header: SortableHeader<TFeatures, TData>;
  numeric?: boolean;
}) {
  const sorted = header.column.getIsSorted();
  const ariaSort =
    sorted === 'asc'
      ? 'ascending'
      : sorted === 'desc'
        ? 'descending'
        : undefined;

  return (
    <TableHead
      aria-sort={ariaSort}
      className={numeric ? 'text-right' : undefined}
      scope="col"
    >
      {header.column.getCanSort() ? (
        <Button
          className={`font-medium ${numeric ? '-mr-2.5 justify-end' : '-ml-2.5'}`}
          onClick={header.column.getToggleSortingHandler()}
          size="sm"
          type="button"
          variant="ghost"
        >
          <FlexRender header={header} />
          {sorted ? sortMarks[sorted] : ''}
        </Button>
      ) : (
        <FlexRender header={header} />
      )}
    </TableHead>
  );
}

// A labelled native select. The empty value means "no filter", so the first option is the reset.
export function FilterSelect({
  label,
  allLabel,
  value,
  options,
  onChange,
}: {
  label: string;
  allLabel: string;
  value: string;
  options: string[];
  onChange: (value: string) => void;
}) {
  return (
    <label className="flex items-center gap-2 text-xs text-muted-foreground">
      <span>{label}</span>
      <select
        className={`${selectClass} max-w-64`}
        onChange={(event) => onChange(event.target.value)}
        value={value}
      >
        <option value="">{allLabel}</option>
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

export function EmptyState({ children }: { children: ReactNode }) {
  return (
    <p className="p-4 text-sm text-muted-foreground" role="status">
      {children}
    </p>
  );
}
