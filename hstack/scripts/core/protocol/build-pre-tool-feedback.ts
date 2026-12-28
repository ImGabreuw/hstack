export function normalizeAdditionalContext(value: unknown) {
  if (Array.isArray(value)) {
    return value
      .map((item) => String(item || '').trim())
      .filter(Boolean)
      .join('\n');
  }
  return String(value || '').trim();
}
export function combineAdditionalContext(current: unknown, next: unknown) {
  const currentText = normalizeAdditionalContext(current);
  const nextText = normalizeAdditionalContext(next);
  if (!currentText) return nextText;
  if (!nextText) return currentText;
  return `${currentText}\n${nextText}`;
}
export function buildPreToolUseAdditionalContext(value: unknown) {
  const additionalContext = normalizeAdditionalContext(value);
  if (!additionalContext) return '';
  return JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      additionalContext,
    },
  });
}
