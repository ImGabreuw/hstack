export type JsonObject = Record<string, unknown>;
import { eventNames, type EventName } from '@harness/contracts/protocol';
export { eventNames };
export type { EventName } from '@harness/contracts/protocol';
type Common = {
  session_id: string;
  cwd: string;
  transcript_path?: string;
  tool_use_id?: string;
};
type ToolEvent<N extends EventName> = Common & {
  hook_event_name: N;
  tool_name: string;
  tool_input: JsonObject;
};
export type PreToolUseEvent = ToolEvent<'PreToolUse'>;
export type PostToolUseEvent = ToolEvent<'PostToolUse'>;
export type PostToolUseFailureEvent = ToolEvent<'PostToolUseFailure'>;
export type SessionStartEvent = Common & {
  hook_event_name: 'SessionStart';
  source: 'startup' | 'resume' | 'clear' | 'compact';
};
export type PreCompactEvent = Common & {
  hook_event_name: 'PreCompact';
  trigger?: string;
};
export type StopEvent = Common & {
  hook_event_name: 'Stop';
  stop_hook_active?: boolean;
};
export type SessionEndEvent = Common & {
  hook_event_name: 'SessionEnd';
  reason?: string;
};
export type UserPromptSubmitEvent = Common & {
  hook_event_name: 'UserPromptSubmit';
};
export type HookEvent =
  | PreToolUseEvent
  | PostToolUseEvent
  | PostToolUseFailureEvent
  | SessionStartEvent
  | PreCompactEvent
  | StopEvent
  | SessionEndEvent
  | UserPromptSubmitEvent;
export type EventOf<N extends EventName> = Extract<
  HookEvent,
  {
    hook_event_name: N;
  }
>;
export function object(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
export function string(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}
export function parseEvent<N extends EventName>(
  value: unknown,
  expected: N,
): EventOf<N> {
  if (
    !object(value) ||
    value.hook_event_name !== expected ||
    !string(value.session_id) ||
    !string(value.cwd) ||
    !String(value.cwd).startsWith('/') ||
    String(value.cwd).includes('\0') ||
    String(value.session_id).length > 512
  )
    throw new Error('invalid event envelope');
  const base = {
    session_id: value.session_id as string,
    cwd: value.cwd as string,
    ...(string(value.transcript_path)
      ? { transcript_path: value.transcript_path as string }
      : {}),
    ...(string(value.tool_use_id)
      ? { tool_use_id: value.tool_use_id as string }
      : {}),
  };
  let result: HookEvent;
  switch (expected) {
    case 'PreToolUse':
    case 'PostToolUse':
    case 'PostToolUseFailure':
      if (!string(value.tool_name) || !object(value.tool_input))
        throw new Error('invalid tool event');
      result = {
        ...base,
        hook_event_name: expected,
        tool_name: value.tool_name as string,
        tool_input: value.tool_input,
      };
      break;
    case 'SessionStart':
      if (
        !['startup', 'resume', 'clear', 'compact'].includes(
          String(value.source),
        )
      )
        throw new Error('invalid session source');
      result = {
        ...base,
        hook_event_name: expected,
        source: value.source as SessionStartEvent['source'],
      };
      break;
    case 'PreCompact':
      result = {
        ...base,
        hook_event_name: expected,
        ...(string(value.trigger) ? { trigger: value.trigger as string } : {}),
      };
      break;
    case 'Stop':
      result = {
        ...base,
        hook_event_name: expected,
        ...(typeof value.stop_hook_active === 'boolean'
          ? { stop_hook_active: value.stop_hook_active }
          : {}),
      };
      break;
    case 'SessionEnd':
      result = {
        ...base,
        hook_event_name: expected,
        ...(string(value.reason) ? { reason: value.reason as string } : {}),
      };
      break;
    case 'UserPromptSubmit':
      result = { ...base, hook_event_name: expected };
      break;
    default:
      throw new Error('unsupported event');
  }
  return result as EventOf<N>;
}
export function targetPaths(input: JsonObject): string[] {
  const paths: unknown[] = [input.file_path, input.file, input.notebook_path];
  if (Array.isArray(input.edits))
    for (const edit of input.edits)
      if (object(edit)) paths.push(edit.file_path);
  return [
    ...new Set(
      paths.filter((p): p is string => typeof p === 'string' && p.length > 0),
    ),
  ];
}
