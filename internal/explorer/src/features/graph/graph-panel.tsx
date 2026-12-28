import type { ReactNode } from 'react';
import { Button } from '../../components/ui/button.tsx';
import { selectClass } from '../../components/ui/input.tsx';
import type { GraphFilters } from '../../lib/graph-model.ts';
import type { GraphNode, GraphNodeType } from '../../lib/graph-types.ts';
import { TypeDot } from './node-styles.tsx';
import {
  defaultSettings,
  sizeMetrics,
  sliders,
  type Settings,
  type SizeMetric,
  type SliderId,
} from './settings.ts';

function Group({
  title,
  open,
  children,
}: {
  title: string;
  open?: boolean;
  children: ReactNode;
}) {
  return (
    <details className="border-t border-border first:border-t-0" open={open}>
      <summary className="cursor-pointer px-3 py-2 text-sm font-medium">
        {title}
      </summary>
      <div className="flex flex-col gap-2 px-3 pb-3 text-xs">{children}</div>
    </details>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-center gap-2">
      <input
        checked={checked}
        className="accent-primary"
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      {children}
    </label>
  );
}

export function GraphPanel({
  nodes,
  filters,
  onFilters,
  settings,
  onSettings,
}: {
  nodes: readonly GraphNode[];
  filters: GraphFilters;
  onFilters: (filters: GraphFilters) => void;
  settings: Settings;
  onSettings: (settings: Settings) => void;
}) {
  const counts = new Map<GraphNodeType, number>();
  for (const { type } of nodes) counts.set(type, (counts.get(type) ?? 0) + 1);

  function toggleType(type: GraphNodeType) {
    const hiddenTypes = new Set(filters.hiddenTypes);
    if (!hiddenTypes.delete(type)) hiddenTypes.add(type);
    onFilters({ ...filters, hiddenTypes });
  }

  const slider = (id: SliderId) => (
    <label className="flex flex-col gap-1" key={id}>
      {sliders[id].label}
      <input
        className="accent-primary"
        max={sliders[id].max}
        min={sliders[id].min}
        onChange={(event) =>
          onSettings({ ...settings, [id]: Number(event.target.value) })
        }
        step={sliders[id].step}
        type="range"
        value={settings[id]}
      />
    </label>
  );

  return (
    <div className="rounded-lg border border-border bg-popover/95 shadow-md">
      <Group open title="Filters">
        {[...counts].map(([type, count]) => (
          <Check
            checked={!filters.hiddenTypes.has(type)}
            key={type}
            onChange={() => toggleType(type)}
          >
            <TypeDot type={type} />
            {type}
            <span className="ml-auto tabular-nums text-muted-foreground">
              {count}
            </span>
          </Check>
        ))}
        <div className="border-t border-border pt-2">
          <Check
            checked={filters.orphans}
            onChange={(orphans) => onFilters({ ...filters, orphans })}
          >
            Orphans (no links)
          </Check>
        </div>
      </Group>
      <Group title="Display">
        <Check
          checked={settings.arrows}
          onChange={(arrows) => onSettings({ ...settings, arrows })}
        >
          Arrows
        </Check>
        <label className="flex flex-col gap-1">
          Node size by
          <select
            className={selectClass}
            onChange={(event) =>
              onSettings({
                ...settings,
                sizeBy: event.target.value as SizeMetric,
              })
            }
            value={settings.sizeBy}
          >
            {Object.entries(sizeMetrics).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {(['textFade', 'nodeSize', 'linkWidth'] as const).map(slider)}
      </Group>
      <Group title="Forces">
        {(['center', 'repel', 'linkForce', 'linkDistance'] as const).map(
          slider,
        )}
        <Button
          onClick={() => onSettings(defaultSettings)}
          size="xs"
          type="button"
          variant="outline"
        >
          Restore defaults
        </Button>
      </Group>
    </div>
  );
}
