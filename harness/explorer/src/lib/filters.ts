// Filters live in the URL, so a filtered view can be bookmarked and shared. Invalid input falls back to the default.
export const rangeDays = ['7', '30', '90'] as const;
export type RangeDays = (typeof rangeDays)[number];

export type UsageFilters = { days: RangeDays; project: string };

type RawParams = Record<string, string | string[] | undefined>;

function first(value: string | string[] | undefined): string {
  return (Array.isArray(value) ? value[0] : value) ?? '';
}

export function parseUsageFilters(params: RawParams): UsageFilters {
  const days = first(params.days);

  return {
    days: (rangeDays as readonly string[]).includes(days)
      ? (days as RangeDays)
      : '30',
    project: first(params.project).slice(0, 200),
  };
}
