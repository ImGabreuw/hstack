const ENABLE_VALUES = new Set(['1', 'true', 'on', 'enabled', 'enable', 'yes']);
export function showRecoveryHints(
  value: unknown = process.env.CLAUDE_SHOW_RECOVERY_HINTS,
) {
  return ENABLE_VALUES.has(
    String(value || '')
      .trim()
      .toLowerCase(),
  );
}
