import type { ComponentProps } from 'react';
import { Bar, BarChart, LabelList, XAxis, YAxis } from 'recharts';
import type { Distribution } from '@hstack/contracts/findings';
import type { Histogram } from '@hstack/contracts/report';
import {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '../../components/ui/chart.tsx';
import { fmt } from '../../types.ts';
import { compact, countOf } from './format.ts';
import { histogramRows, type HistogramRow } from './histogram-rows.ts';
import { HistogramTable } from './histogram-table.tsx';

const chartConfig = {
  below: {
    label: 'Below threshold',
    color: 'color-mix(in srgb, var(--muted-foreground) 45%, transparent)',
  },
  above: { label: 'At or above threshold', color: 'var(--primary)' },
} satisfies ChartConfig;

const valueLabel = (
  <LabelList
    position="top"
    offset={8}
    className="fill-foreground"
    fontSize={12}
    formatter={countOf}
  />
);

function Legend({ threshold, share }: { threshold: string; share: number }) {
  return (
    <>
      <span className="flex items-center gap-1.5">
        <span
          aria-hidden
          className="size-2.5 rounded-sm bg-muted-foreground/45"
        />
        Below {threshold}
      </span>
      <span className="flex items-center gap-1.5">
        <span aria-hidden className="size-2.5 rounded-sm bg-primary" />
        At or above:{' '}
        <strong className="font-semibold text-foreground">{share}%</strong>
      </span>
    </>
  );
}

// The bars use the histogram's own axis. Tooltips show the range and the
// real count.
export function DistributionChart({
  histogram,
  distribution,
}: {
  histogram: Histogram;
  distribution: Distribution;
}) {
  if (histogram.samples === 0 || histogram.thresholdBin === null) {
    return (
      <p className="text-sm text-muted-foreground">
        No samples in this window.
      </p>
    );
  }

  const unit = distribution.unit;
  const rows = histogramRows(histogram);
  const share = Math.round(
    (histogram.atOrAboveThreshold / histogram.samples) * 100,
  );
  const threshold = `${compact(distribution.threshold)} ${unit}`;
  const overflow =
    histogram.overflow > 0
      ? ` · ${fmt(histogram.overflow)} over ${compact(histogram.axisMax)}`
      : '';

  return (
    <figure>
      <figcaption className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
        <Legend threshold={threshold} share={share} />
        <span className="ml-auto tabular-nums" title={distribution.population}>
          {fmt(histogram.samples)} samples · median{' '}
          {compact(histogram.median ?? 0)} · log scale{overflow}
        </span>
      </figcaption>
      <div className="overflow-x-auto">
        <ChartContainer
          config={chartConfig}
          className="aspect-auto h-48 w-full min-w-3xl"
        >
          <BarChart data={rows} margin={{ top: 20 }} accessibilityLayer>
            <XAxis
              dataKey="range"
              interval={0}
              tickLine={false}
              axisLine={false}
              tickMargin={8}
            />
            <YAxis hide />
            <ChartTooltip
              cursor={false}
              content={<RangeTooltip unit={unit} />}
            />
            <Bar
              dataKey="below"
              stackId="bins"
              fill="var(--color-below)"
              radius={4}
              isAnimationActive={false}
            >
              {valueLabel}
            </Bar>
            <Bar
              dataKey="above"
              stackId="bins"
              fill="var(--color-above)"
              radius={4}
              isAnimationActive={false}
            >
              {valueLabel}
            </Bar>
          </BarChart>
        </ChartContainer>
      </div>
      <HistogramTable rows={rows} histogram={histogram} unit={unit} />
    </figure>
  );
}

// Recharts clones this element with `active` and `payload`, so forward them.
function RangeTooltip({
  unit,
  ...props
}: ComponentProps<typeof ChartTooltipContent> & { unit: string }) {
  return (
    <ChartTooltipContent
      {...props}
      labelFormatter={(_label, payload) => {
        const row = payload?.[0]?.payload as HistogramRow | undefined;
        return row ? `${row.range} ${unit}` : '';
      }}
      formatter={(_value, _name, item) => (
        <span>{fmt(Number(item.payload?.count))} samples</span>
      )}
    />
  );
}
