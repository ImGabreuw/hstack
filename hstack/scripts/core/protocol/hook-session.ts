export function resolveHookSessionId(
  rawInput: string,
  env: NodeJS.ProcessEnv = process.env,
): string {
  let sessionId: unknown;
  try {
    const input: unknown = JSON.parse(rawInput);
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      sessionId = 'session_id' in input ? input.session_id : undefined;
    }
  } catch {}
  return (
    [sessionId, env.CLAUDE_SESSION_ID].find(
      (value): value is string =>
        typeof value === 'string' && value.trim().length > 0,
    ) || ''
  );
}
