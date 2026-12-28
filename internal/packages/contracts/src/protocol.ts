export const eventNames = [
  'PreToolUse',
  'PostToolUse',
  'PostToolUseFailure',
  'SessionStart',
  'PreCompact',
  'Stop',
  'SessionEnd',
  'UserPromptSubmit',
] as const;

export type EventName = (typeof eventNames)[number];
