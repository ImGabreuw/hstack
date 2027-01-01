import { fmt } from '../../types.ts';

// Sizes read as 1k, 2.5k or 1.2M. Values under 1,000 keep their digits.
export function compact(value: number): string {
  const size = Math.abs(value);
  if (size < 1_000) return fmt(value);
  // 999,950 and up would round to "1000k", so they switch to M first.
  if (size < 999_950) return `${Math.round(value / 100) / 10}k`;
  return `${Math.round(value / 100_000) / 10}M`;
}

// Labels show the real count. The bar height is log10(count + 1), so the
// label inverts it.
export function countOf(height: unknown): string {
  return height == null ? '' : fmt(Math.round(10 ** Number(height) - 1));
}

// Evidence keys are stored as snake_case or camelCase. The Explorer shows
// them as lowercase words.
export function evidenceLabel(key: string): string {
  return key
    .replaceAll('_', ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .toLowerCase();
}
