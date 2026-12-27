import { object, string, targetPaths } from '../protocol/events.ts';
import { relative, resolve, isAbsolute, sep } from 'node:path';
import type { Summary } from '@harness/contracts/summary';
import { emptySummary, mergeSummary } from '@harness/utils/memory';
export function safeText(text: string, max = 200): string {
  return text
    .replace(/[\x00-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}
export function withinProject(
  cwd: string,
  root: string,
  candidate: string,
): string | undefined {
  if (candidate.includes('\0')) return;
  const rel = relative(root, resolve(cwd, candidate));
  if (!rel || rel === '..' || isAbsolute(rel) || rel.startsWith('..' + sep))
    return;
  return safeText(rel, 256);
}
function redactPrompt(text: string): string {
  return safeText(
    text.replace(
      /(?:sk-[\w-]{12,}|gh[pousr]_[\w-]{12,}|(?:api[_ -]?key|password|token|secret)\s*[:=]\s*\S+)/gi,
      '[REDACTED]',
    ),
  );
}
export function summarizeTranscript(
  text: string,
  project: string,
  cwd: string,
  capturePrompts: boolean,
  size: number,
  truncated: boolean,
): Summary {
  const result = emptySummary();
  result.transcriptBytes = size;
  result.truncated = truncated;
  function addTool(name: unknown, input: unknown): void {
    if (typeof name !== 'string') return;
    result.tools.push(safeText(name, 80));
    if (
      object(input) &&
      ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(name)
    ) {
      for (const path of targetPaths(input)) {
        const target = withinProject(cwd, project, path);
        if (target) result.files.push(target);
      }
    }
  }
  for (const line of text.split('\n')) {
    let entry: unknown;
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (!object(entry)) continue;
    const msg = object(entry.message) ? entry.message : entry;
    if (entry.type === 'tool_use' || entry.tool_name)
      addTool(entry.tool_name ?? entry.name, entry.tool_input ?? entry.input);
    const content = msg.content;
    if (Array.isArray(content))
      for (const block of content)
        if (object(block) && block.type === 'tool_use')
          addTool(block.name, block.input);
    if (
      !capturePrompts ||
      entry.isCompactSummary === true ||
      (entry.type !== 'user' && msg.role !== 'user')
    )
      continue;
    if (
      Array.isArray(content) &&
      content.some((block) => object(block) && block.type === 'tool_result')
    )
      continue;
    const raw =
      string(content) ??
      (Array.isArray(content)
        ? content
            .filter(object)
            .filter((block) => block.type === 'text')
            .map((block) => string(block.text) ?? '')
            .join(' ')
        : '');
    if (
      !raw ||
      /^\s*<(local-command-|command-|system-reminder|task-notification)/i.test(
        raw,
      )
    )
      continue;
    const clean = redactPrompt(raw);
    if (clean) result.tasks.push(clean);
  }
  return mergeSummary(emptySummary(), result);
}
