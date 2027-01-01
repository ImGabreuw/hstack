import { ReportScreen } from '../../../features/report/report-screen.tsx';
import { parseUsageFilters } from '../../../lib/filters.ts';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function ReportPage({ searchParams }: Props) {
  return <ReportScreen filters={parseUsageFilters(await searchParams)} />;
}
