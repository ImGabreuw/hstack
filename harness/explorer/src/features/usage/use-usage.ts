import type { Usage } from '@harness/contracts/usage';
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

export function projectNames(usage: Usage | null): string[] {
  return (usage?.projects ?? [])
    .map((row) => rowText(row.project_id))
    .filter((project) => project !== '');
}
