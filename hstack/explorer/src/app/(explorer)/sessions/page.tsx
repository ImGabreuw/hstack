import { SessionsScreen } from '../../../features/sessions/sessions-screen.tsx';
import { parseUsageFilters } from '../../../lib/filters.ts';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function SessionsPage({ searchParams }: Props) {
  return <SessionsScreen filters={parseUsageFilters(await searchParams)} />;
}
