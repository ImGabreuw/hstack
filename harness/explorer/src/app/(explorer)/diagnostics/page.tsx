import { DiagnosticsScreen } from '../../../features/diagnostics/diagnostics-screen.tsx';
import { parseUsageFilters } from '../../../lib/filters.ts';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function DiagnosticsPage({ searchParams }: Props) {
  return <DiagnosticsScreen filters={parseUsageFilters(await searchParams)} />;
}
