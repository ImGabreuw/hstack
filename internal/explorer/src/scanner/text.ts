import { createHash } from 'node:crypto';

export const hash = (text: string) =>
  createHash('sha256').update(text).digest('hex');

export const estimateTokens = (text: string) =>
  Math.ceil(Buffer.byteLength(text) / 4);

export function asRecord(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value))
    return {};

  return value as Record<string, unknown>;
}

export function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}
