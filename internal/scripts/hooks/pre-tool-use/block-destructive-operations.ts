import { classifyDestructiveCommand } from './require-operation-evidence.ts';
function run(rawInput: string, options: { env?: NodeJS.ProcessEnv } = {}) {
  const env = options.env || process.env;
  if (
    !['1', 'true', 'yes', 'on'].includes(
      String(env.CLAUDE_BLOCK_DESTRUCTIVE || '')
        .trim()
        .toLowerCase(),
    )
  )
    return rawInput;
  let input;
  try {
    input = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
  } catch {
    return rawInput;
  }
  const command = String(input?.tool_input?.command || '');
  const findings = classifyDestructiveCommand(
    input?.tool_name || 'Bash',
    command,
  );
  if (findings.length === 0) return rawInput;
  return {
    stderr:
      '[Hook] BLOCKED: destructive command (permanent delete, history rewrite or force push). ' +
      'Run it yourself if it is intended, or unset CLAUDE_BLOCK_DESTRUCTIVE.',
    exitCode: 2,
  };
}
export { run };
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run, { blockTruncated: true });
}
