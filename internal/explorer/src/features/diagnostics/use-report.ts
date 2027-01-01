import type { Report } from '@hstack/contracts/report';
import { parseReport } from '../../types.ts';
import {
  resourceData,
  resourceMessage,
  usePollingResource,
} from '../../hooks/use-polling-resource.ts';
import type { UsageFilters } from '../../lib/filters.ts';
import { useExplorer } from '../shell/explorer-context.tsx';

export function useReport(filters: UsageFilters): {
  report: Report | null;
  message: string | null;
} {
  const { refreshKey } = useExplorer();
  const query = new URLSearchParams({ days: filters.days });
  if (filters.project) query.set('project', filters.project);

  const state = usePollingResource(
    `/api/report?${query.toString()}`,
    30_000,
    parseReport,
    refreshKey,
    'Telemetry unavailable',
  );

  return { report: resourceData(state), message: resourceMessage(state) };
}
