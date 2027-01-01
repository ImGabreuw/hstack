import {
  columnFilteringFeature,
  createColumnHelper,
  createExpandedRowModel,
  createFilteredRowModel,
  filterFn_equals,
  rowExpandingFeature,
  tableFeatures,
  useTable,
  type ColumnFiltersState,
  type ExpandedState,
  type SortingState,
} from '@tanstack/react-table';
import { useMemo, useState } from 'react';
import {
  EmptyState,
  FilterSelect,
  SortableHead,
  sortingFeatures,
  tableShellClass,
} from '../../components/data-table-parts.tsx';
import { Button } from '../../components/ui/button.tsx';
import { Icon } from '../../components/ui/icon.tsx';
import {
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableRow,
} from '../../components/ui/table.tsx';
import {
  activityLabels,
  formatDuration,
  isFlagged,
  statusLabels,
  timelineTree,
  promptHeading,
  type TimelineRow,
  type PromptNode,
} from '../../lib/session-timeline.ts';
import { activityStyle } from './activity-style.ts';

type TimelineNode = TimelineRow | PromptNode;

const isPrompt = (node: TimelineNode): node is PromptNode => 'subRows' in node;

// Filtering keeps a prompt when one of its activities matches. Sorting reorders activities inside their prompt.
const features = tableFeatures({
  ...sortingFeatures,
  columnFilteringFeature,
  rowExpandingFeature,
  filteredRowModel: createFilteredRowModel(),
  expandedRowModel: createExpandedRowModel(),
  filterFns: { equals: filterFn_equals },
});

const helper = createColumnHelper<typeof features, TimelineNode>();

// Columns read the labels a reader sees, so filter options and sort order match the table.
const columns = helper.columns([
  helper.accessor(
    (node) => (isPrompt(node) ? undefined : activityLabels[node.kind]),
    { id: 'kind', header: 'Type', filterFn: 'equals' },
  ),
  helper.accessor((node) => (isPrompt(node) ? undefined : node.label), {
    id: 'label',
    header: 'Activity',
    filterFn: 'equals',
  }),
  helper.accessor((node) => (isPrompt(node) ? undefined : node.offsetMs), {
    id: 'offsetMs',
    header: 'Started',
  }),
  helper.accessor(
    (node) => (isPrompt(node) ? undefined : (node.durationMs ?? undefined)),
    { id: 'durationMs', header: 'Duration' },
  ),
  helper.accessor(
    (node) => (isPrompt(node) ? undefined : statusLabels[node.status]),
    { id: 'status', header: 'Status', filterFn: 'equals' },
  ),
]);

const numericColumns = new Set(['offsetMs', 'durationMs']);

function distinct(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function ActivityRow({ row }: { row: TimelineRow }) {
  const style = activityStyle[row.kind];

  return (
    <TableRow>
      <TableCell>
        <span
          className="flex items-center gap-1.5 whitespace-nowrap"
          style={{ color: style.color }}
        >
          <Icon className="size-3.5" name={style.icon} />
          <span className="text-foreground">{activityLabels[row.kind]}</span>
        </span>
      </TableCell>
      <TableCell className="break-all" title={row.title}>
        {row.label}
      </TableCell>
      <TableCell className="text-right tabular-nums whitespace-nowrap">
        {formatDuration(row.offsetMs)}
      </TableCell>
      <TableCell className="text-right tabular-nums whitespace-nowrap">
        {row.durationMs === null ? '—' : formatDuration(row.durationMs)}
      </TableCell>
      <TableCell
        className={
          isFlagged(row.status)
            ? 'whitespace-nowrap text-destructive'
            : 'whitespace-nowrap'
        }
      >
        {statusLabels[row.status]}
      </TableCell>
    </TableRow>
  );
}

export function ActivityTable({ rows }: { rows: TimelineRow[] }) {
  const [sorting, setSorting] = useState<SortingState>([]);
  const [columnFilters, setColumnFilters] = useState<ColumnFiltersState>([]);
  // Prompts start collapsed. The session refreshes and hands over new row objects, so autoResetExpanded stays off to keep what the reader opened.
  const [expanded, setExpanded] = useState<ExpandedState>({});
  const data = useMemo<TimelineNode[]>(() => timelineTree(rows), [rows]);

  const table = useTable({
    features,
    data,
    columns,
    getRowId: (node) => node.id,
    getSubRows: (node) => (isPrompt(node) ? node.subRows : undefined),
    filterFromLeafRows: true,
    autoResetExpanded: false,
    state: { sorting, columnFilters, expanded },
    onSortingChange: setSorting,
    onColumnFiltersChange: setColumnFilters,
    onExpandedChange: setExpanded,
  });

  const options = useMemo(
    () => ({
      kind: distinct(rows.map((row) => activityLabels[row.kind])),
      label: distinct(rows.map((row) => row.label)),
      status: distinct(rows.map((row) => statusLabels[row.status])),
    }),
    [rows],
  );

  const filterValue = (id: string) =>
    (table.getColumn(id)?.getFilterValue() as string | undefined) ?? '';
  const setFilter = (id: string, value: string) =>
    table.getColumn(id)?.setFilterValue(value || undefined);

  // Counted from the filtered model: a collapsed prompt hides its activities, but they still match.
  const matched = table
    .getFilteredRowModel()
    .rows.reduce((count, prompt) => count + prompt.subRows.length, 0);

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 lg:gap-3">
        <FilterSelect
          allLabel="All types"
          label="Type"
          onChange={(value) => setFilter('kind', value)}
          options={options.kind}
          value={filterValue('kind')}
        />
        <FilterSelect
          allLabel="All activities"
          label="Activity"
          onChange={(value) => setFilter('label', value)}
          options={options.label}
          value={filterValue('label')}
        />
        <FilterSelect
          allLabel="All statuses"
          label="Status"
          onChange={(value) => setFilter('status', value)}
          options={options.status}
          value={filterValue('status')}
        />
        {columnFilters.length > 0 && (
          <Button
            onClick={() => setColumnFilters([])}
            size="sm"
            type="button"
            variant="ghost"
          >
            Clear filters
          </Button>
        )}
        <span
          aria-live="polite"
          className="ml-auto text-xs text-muted-foreground"
        >
          {matched} of {rows.length} activities
        </span>
      </div>

      <div className={`${tableShellClass} max-h-[70vh]`}>
        <Table aria-label="Session timeline">
          <TableHeader className="sticky top-0 z-10 bg-secondary">
            {table.getHeaderGroups().map((group) => (
              <TableRow key={group.id}>
                {group.headers.map((header) => (
                  <SortableHead
                    header={header}
                    key={header.id}
                    numeric={numericColumns.has(header.column.id)}
                  />
                ))}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {table.getExpandedRowModel().rows.map((row) => {
              if (!isPrompt(row.original))
                return <ActivityRow key={row.id} row={row.original} />;

              const count = `${row.subRows.length} ${row.subRows.length === 1 ? 'activity' : 'activities'}`;

              return (
                <TableRow
                  className="bg-muted/40 hover:bg-muted/40"
                  key={row.id}
                >
                  <TableCell className="p-0" colSpan={columns.length}>
                    <button
                      aria-expanded={row.getIsExpanded()}
                      className="flex w-full items-center gap-2 px-2 py-2 text-left font-medium hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      onClick={() => row.toggleExpanded()}
                      type="button"
                    >
                      <Icon
                        className="size-4 text-muted-foreground"
                        name={
                          row.getIsExpanded() ? 'chevronDown' : 'chevronRight'
                        }
                      />
                      {promptHeading(row.original.promptNumber)}
                      <span className="text-xs font-normal text-muted-foreground">
                        {count}
                      </span>
                    </button>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {matched === 0 && (
          <EmptyState>No activity matches these filters.</EmptyState>
        )}
      </div>
    </div>
  );
}
