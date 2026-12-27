import type { EventName } from './events.ts';
export type PolicyDecision =
  | {
      kind: 'abstain';
    }
  | {
      kind: 'deny';
      reason: string;
    };
export type HookResult =
  | PolicyDecision
  | {
      kind: 'context';
      text: string;
    };
export const abstain: PolicyDecision = { kind: 'abstain' };
export function render(
  e: EventName,
  result: HookResult,
): {
  code: 0 | 2;
  stdout: string;
  stderr: string;
} {
  if (result.kind === 'abstain') return { code: 0, stdout: '', stderr: '' };
  if (result.kind === 'deny') {
    if (e !== 'PreToolUse')
      throw new Error('deny only supported for PreToolUse');
    return { code: 2, stdout: '', stderr: result.reason + '\n' };
  }
  if (
    !['PreToolUse', 'PostToolUse', 'SessionStart', 'UserPromptSubmit'].includes(
      e,
    )
  )
    throw new Error('context not supported for this event');
  return {
    code: 0,
    stderr: '',
    stdout:
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: e,
          additionalContext: result.text,
        },
      }) + '\n',
  };
}
