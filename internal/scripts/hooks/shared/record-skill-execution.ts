import { recordSkillExecution } from '../../infrastructure/state/skill-execution-log.ts';
const MAX_SKILL_ID = 128;
const MAX_SKILL_VERSION = 64;
const SKILL_ID_PATTERN = /^[A-Za-z0-9._:@/-]+$/;
const SKILL_VERSION_PATTERN = /^[A-Za-z0-9._+-]+$/;
function boundedIdentifier(value: string, maxLength: number, pattern: RegExp) {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > maxLength) {
    return null;
  }
  return pattern.test(trimmed) ? trimmed : null;
}
function firstIdentifier(maxLength: number, pattern: RegExp, ...values: any[]) {
  for (const value of values) {
    const identifier = boundedIdentifier(value, maxLength, pattern);
    if (identifier) {
      return identifier;
    }
  }
  return null;
}
function extractSkillId(toolInput: {
  skill_id: any;
  skillId: any;
  skill: any;
  name: any;
  command: any;
}) {
  if (typeof toolInput === 'string') {
    return boundedIdentifier(toolInput, MAX_SKILL_ID, SKILL_ID_PATTERN);
  }
  if (!toolInput || typeof toolInput !== 'object') {
    return null;
  }
  return firstIdentifier(
    MAX_SKILL_ID,
    SKILL_ID_PATTERN,
    toolInput.skill_id,
    toolInput.skillId,
    toolInput.skill,
    toolInput.name,
    toolInput.command,
  );
}
function deriveOutcome(payload: {
  hook_event_name: string;
  tool_response: any;
  tool_output: any;
}) {
  if (payload && payload.hook_event_name === 'PostToolUseFailure') {
    return 'failure';
  }
  const response =
    (payload && (payload.tool_response ?? payload.tool_output)) || null;
  if (response && typeof response === 'object') {
    if (response.is_error === true || response.isError === true) {
      return 'failure';
    }
    if (
      typeof response.status === 'string' &&
      /error|fail/i.test(response.status)
    ) {
      return 'failure';
    }
    if (
      typeof response.error === 'string' &&
      response.error.trim().length > 0
    ) {
      return 'failure';
    }
  }
  return 'success';
}
const SKILL_TOOL_NAME = 'skill';
function isSkillToolCall(payload: { tool_name: any }) {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  const toolName = payload.tool_name;
  return (
    typeof toolName === 'string' &&
    toolName.trim().toLowerCase() === SKILL_TOOL_NAME
  );
}
function buildRecord(payload: { tool_input: any }) {
  const skillId = extractSkillId(payload.tool_input);
  if (!skillId) {
    return null;
  }
  const input =
    payload.tool_input && typeof payload.tool_input === 'object'
      ? payload.tool_input
      : {};
  const skillVersion =
    firstIdentifier(
      MAX_SKILL_VERSION,
      SKILL_VERSION_PATTERN,
      input.skill_version,
      input.skillVersion,
      input.version,
    ) || 'unknown';
  return {
    skill_id: skillId,
    skill_version: skillVersion,
    task_description: `Skill invocation: ${skillId}`,
    outcome: deriveOutcome(
      payload as unknown as {
        hook_event_name: string;
        tool_response: any;
        tool_output: any;
      },
    ),
  };
}
function run(rawInput: string) {
  try {
    const payload =
      typeof rawInput === 'string'
        ? rawInput.trim()
          ? JSON.parse(rawInput)
          : {}
        : rawInput;
    if (isSkillToolCall(payload)) {
      const record = buildRecord(payload);
      if (record) {
        recordSkillExecution(record);
      }
    }
  } catch {}
}
export { buildRecord, deriveOutcome, extractSkillId, isSkillToolCall, run };
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
}
