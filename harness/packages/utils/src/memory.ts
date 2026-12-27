import type { Summary } from '@harness/contracts/summary';

export const emptySummary = (): Summary => ({
  tasks: [],
  tools: [],
  files: [],
  truncated: false,
  transcriptBytes: 0,
});

export function mergeSummary(previous: Summary, next: Summary): Summary {
  const unique = (items: string[], max: number) =>
    [...new Set(items.filter(Boolean))].slice(-max);

  return {
    tasks: unique([...previous.tasks, ...next.tasks], 10),
    tools: unique([...previous.tools, ...next.tools], 20),
    files: unique([...previous.files, ...next.files], 30),
    truncated: previous.truncated || next.truncated,
    transcriptBytes: Math.max(previous.transcriptBytes, next.transcriptBytes),
  };
}
