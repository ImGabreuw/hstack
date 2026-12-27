import { test, expect } from 'bun:test';
import { parseEvent } from '../../core/protocol/events.ts';
import { render } from '../../core/protocol/results.ts';
import { protectConfig } from '../../core/policies/config-protection.ts';
import { warnDocumentation } from '../../core/policies/doc-warning.ts';
import { summarizeTranscript } from '../../core/memory/summary.ts';
import { mergeSummary, emptySummary } from '@harness/utils/memory';
import { selectContext } from '../../core/context/selection.ts';
import { readInput } from '../../infrastructure/hook-runtime.ts';
const env = {
  hook_event_name: 'PreToolUse',
  session_id: 's',
  cwd: '/repo',
  tool_name: 'Edit',
};
test('event validation rejects malformed and wrong event', () => {
  expect(() => parseEvent({ ...env, tool_input: [] }, 'PreToolUse')).toThrow();
  expect(() => parseEvent({ ...env, tool_input: {} }, 'PostToolUse')).toThrow();
});
test('config: allow creation but deny existing shared or per-edit files', () => {
  const input = parseEvent(
    {
      ...env,
      tool_input: {
        file_path: 'ordinary.ts',
        edits: [{ file_path: 'eslint.config.base.mjs' }],
      },
    },
    'PreToolUse',
  );
  expect(protectConfig(input, (path) => path.endsWith('base.mjs')).kind).toBe(
    'deny',
  );
  expect(protectConfig(input, () => false).kind).toBe('abstain');
});
test('docs: only ad-hoc outside structured dirs', () => {
  const get = (file_path: string) =>
    parseEvent({ ...env, tool_input: { file_path } }, 'PreToolUse');
  expect(warnDocumentation(get('/repo/NOTES.md')).kind).toBe('context');
  expect(warnDocumentation(get('/repo/docs/NOTES.md')).kind).toBe('abstain');
  expect(warnDocumentation(get('/repo/README.md')).kind).toBe('abstain');
});
test('protocol is silent on abstain; never emits allow', () => {
  expect(render('PreToolUse', { kind: 'abstain' })).toEqual({
    code: 0,
    stdout: '',
    stderr: '',
  });
  expect(render('PreToolUse', { kind: 'deny', reason: 'x' }).code).toBe(2);
  expect(
    JSON.parse(render('SessionStart', { kind: 'context', text: 'x' }).stdout),
  ).toEqual({
    hookSpecificOutput: {
      hookEventName: 'SessionStart',
      additionalContext: 'x',
    },
  });
});
test('oversize rejects rather than parsing prefix', async () => {
  async function* chunks() {
    yield Buffer.from('{}');
    yield Buffer.from(' '.repeat(50));
  }
  await expect(readInput(10, chunks())).rejects.toThrow();
});
test('transcript summary captures only paths/tool metadata unless opt in', () => {
  const lines = [
    { type: 'user', message: { role: 'user', content: 'password=secret hi' } },
    {
      type: 'user',
      isCompactSummary: true,
      message: { role: 'user', content: 'synthetic' },
    },
    {
      type: 'assistant',
      message: {
        content: [
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: '/repo/a.ts', new_string: 'private' },
          },
          {
            type: 'tool_use',
            name: 'Edit',
            input: { file_path: '/other/b.ts' },
          },
        ],
      },
    },
  ]
    .map((x) => JSON.stringify(x))
    .join('\n');
  const summary = summarizeTranscript(
    lines + '\nbroken',
    '/repo',
    '/repo',
    false,
    50,
    false,
  );
  expect(summary.tasks).toEqual([]);
  expect(summary.files).toEqual(['a.ts']);
  expect(JSON.stringify(summary)).not.toContain('private');
  expect(
    summarizeTranscript(lines, '/repo', '/repo', true, 50, false).tasks,
  ).toEqual(['[REDACTED] hi']);
  expect(mergeSummary(summary, emptySummary()).files).toEqual(['a.ts']);
});
test('context budget is hard capped', () => {
  expect(selectContext(['x'.repeat(1000)], [], 50).length).toBe(50);
  expect(selectContext([], [], 50)).toBe('');
});
test('dotfiles structured .codex docs are preserved', () => {
  const input = parseEvent(
    { ...env, tool_input: { file_path: '/repo/.codex/NOTES.md' } },
    'PreToolUse',
  );
  expect(warnDocumentation(input).kind).toBe('abstain');
});
test('idle stdin fails closed for critical callers, without waiting indefinitely', async () => {
  const stalled: AsyncIterable<Buffer> = {
    [Symbol.asyncIterator]: () => ({ next: () => new Promise(() => {}) }),
  };
  await expect(readInput(1024, stalled, 10)).rejects.toThrow(
    'stdin idle timeout',
  );
});
