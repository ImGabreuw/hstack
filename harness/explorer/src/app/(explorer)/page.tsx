import { GraphScreen } from '../../features/graph/graph-screen.tsx';
import { parseViewId } from '../../lib/graph-model.ts';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function GraphPage({ searchParams }: Props) {
  return <GraphScreen view={parseViewId((await searchParams).view)} />;
}
