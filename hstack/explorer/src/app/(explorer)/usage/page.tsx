import { UsageScreen } from '../../../features/usage/usage-screen.tsx';
import { parseUsageFilters } from '../../../lib/filters.ts';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function UsagePage({ searchParams }: Props) {
  return <UsageScreen filters={parseUsageFilters(await searchParams)} />;
}
