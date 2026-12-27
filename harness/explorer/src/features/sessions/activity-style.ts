import type { ActivityKind } from '@harness/contracts/session';
import type { IconName } from '../../components/ui/icon.tsx';

// Visual identity of each activity kind. Labels live in lib/session-timeline.ts.
export const activityStyle: Record<
  ActivityKind,
  { icon: IconName; color: string }
> = {
  tool: { icon: 'tool', color: 'var(--chart-1)' },
  agent: { icon: 'agent', color: 'var(--chart-2)' },
  skill: { icon: 'skill', color: 'var(--chart-4)' },
  rule: { icon: 'rule', color: 'var(--muted-foreground)' },
  hook: { icon: 'hook', color: 'var(--chart-5)' },
  error: { icon: 'alert', color: 'var(--destructive)' },
  compaction: { icon: 'compact', color: 'var(--chart-3)' },
};
