import type { Usage } from '@hstack/contracts/usage';
import { rowText, parseUsage } from '../../types.ts';
import {
  resourceData,
  resourceMessage,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import type { UsageFilters } from '../../lib/filters.ts';
import { useExplorer } from '../shell/explorer-context.tsx';

export function useUsage(filters: UsageFilters): {
  usage: Usage | null;
  message: string | null;
} {
  const { refreshKey } = useExplorer();
  const query = new URLSearchParams({ days: filters.days });
  if (filters.project) query.set('project', filters.project);

  const state = usePollingResource(
    `/api/usage?${query.toString()}`,
    10_000,
    parseUsage,
    refreshKey,
    'Telemetry unavailable',
  );

  return { usage: resourceData(state), message: resourceMessage(state) };
}

export type ProjectOption = { id: string; label: string };

// Two folders can share a name, so a repeated name falls back to its path.
export function projectOptions(usage: Usage | null): ProjectOption[] {
  const rows = usage?.projects ?? [];
  const names = rows.map((row) => rowText(row.name));

  return rows
    .map((row, index) => {
      const id = rowText(row.project_id);
      const name = names[index]!;
      const repeated = names.indexOf(name) !== names.lastIndexOf(name);
      const label = (repeated ? rowText(row.root_path) : name) || id;

      return { id, label };
    })
    .filter((project) => project.id !== '');
}

export function projectLabel(usage: Usage | null, id: string): string {
  return (
    projectOptions(usage).find((project) => project.id === id)?.label ?? id
  );
}
