import type { UsageRow } from '@harness/contracts/usage';
import { formatTimestamp } from '../../types.ts';

export function withFormattedTimestamps(rows: UsageRow[]): UsageRow[] {
  return rows.map((row) => ({
    ...row,
    recorded_at: formatTimestamp(row.recorded_at),
  }));
}
