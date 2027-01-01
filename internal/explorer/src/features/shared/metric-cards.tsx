export type Metric = {
  label: string;
  value: string;
  note?: string;
  tone?: 'warning' | undefined;
};

export function MetricGrid({ metrics }: { metrics: Metric[] }) {
  return (
    <dl className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
      {metrics.map((metric) => (
        <div
          className="flex min-h-24 flex-col gap-2 rounded-lg border border-border bg-card p-4"
          key={metric.label}
        >
          <dt className="text-xs text-muted-foreground">{metric.label}</dt>
          <dd
            className={`text-2xl font-semibold tabular-nums ${metric.tone === 'warning' ? 'text-warning' : ''}`}
          >
            {metric.value}
          </dd>
          {metric.note && (
            <dd className="text-xs text-muted-foreground">{metric.note}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
