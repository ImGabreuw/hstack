import { digest } from './filesystem.ts';

export const identity = (...parts: unknown[]) => digest(JSON.stringify(parts));

export const str = (value: unknown, max = 512): string | null =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= max &&
  !value.includes('\0')
    ? value
    : null;

export const count = (value: unknown): number | null => {
  if (
    typeof value !== 'number' &&
    (typeof value !== 'string' || !/^\d+$/.test(value))
  )
    return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
};

export const obj = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

export const list = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];
