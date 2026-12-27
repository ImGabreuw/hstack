import { basename } from 'node:path';
import { string } from '../protocol/events.ts';
import type { PreToolUseEvent } from '../protocol/events.ts';
import { abstain } from '../protocol/results.ts';
import type { HookResult } from '../protocol/results.ts';
export function warnDocumentation(event: PreToolUseEvent): HookResult {
  const path = string(event.tool_input.file_path);
  if (!path) return abstain;
  const normalized = path.replaceAll('\\', '/');
  if (
    !/^(NOTES|TODO|SCRATCH|TEMP|DRAFT|BRAINSTORM|SPIKE|DEBUG|WIP)\.(md|txt)$/.test(
      basename(normalized),
    ) ||
    /(^|\/)(docs|\.claude|\.codex|\.github|commands|skills|benchmarks|templates|\.history|memory)\//.test(
      normalized,
    )
  )
    return abstain;
  return {
    kind: 'context',
    text: '[Harness] Ad-hoc documentation filename detected. Prefer a structured directory such as docs/, .claude/ or .codex/.',
  };
}
