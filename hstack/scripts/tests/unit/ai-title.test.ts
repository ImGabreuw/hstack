import { expect, test } from 'bun:test';
import { lastAiTitle } from '../../core/memory/ai-title.ts';

const titled = (aiTitle: string) =>
  JSON.stringify({ type: 'ai-title', aiTitle, sessionId: 's1' });

test('the latest ai-title names the session', () => {
  const transcript = [
    JSON.stringify({ type: 'user', message: 'oi' }),
    titled('Primeiro nome'),
    titled('Nome atualizado'),
    JSON.stringify({ type: 'assistant', message: 'ok' }),
  ].join('\n');

  expect(lastAiTitle(transcript)).toBe('Nome atualizado');
});

test('a transcript without an ai-title yields null, and malformed lines are skipped', () => {
  expect(lastAiTitle(JSON.stringify({ type: 'user' }))).toBeNull();
  expect(
    lastAiTitle(['{"type":"ai-title", broken', titled('Válido')].join('\n')),
  ).toBe('Válido');
});

test('blank titles are ignored and long titles are capped at 200 characters', () => {
  expect(lastAiTitle([titled('Antes'), titled('   ')].join('\n'))).toBe(
    'Antes',
  );
  expect(lastAiTitle(titled('a'.repeat(300)))).toHaveLength(200);
});
