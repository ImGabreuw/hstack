import { Bar, BarChart, LabelList, XAxis, YAxis } from 'recharts';
import type { Distribution } from '@hstack/contracts/findings';
import type { Histogram } from '@hstack/contracts/report';
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from '../../components/ui/chart.tsx';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '../../components/ui/table.tsx';
import { fmt } from '../../types.ts';

const chartConfig = {
  below: { label: 'Below threshold', color: 'var(--muted-foreground)' },
  above: { label: 'At or above threshold', color: 'var(--chart-2)' },
} satisfies ChartConfig;

type Row = {
  range: string;
  count: number;
  // Bar height on the log scale, set on one series only. Null keeps the other series out of the stack and labels.
  below: number | null;
  above: number | null;
};

// Bar height is log10(count + 1). A bin with one sample stays visible next to a bin with 1,591 samples.
function rows(histogram: Histogram, thresholdBin: number): Row[] {
  return histogram.bins.map((bin, index) => {
    const height = bin.count > 0 ? Math.log10(bin.count + 1) : null;
    const atOrAbove = index >= thresholdBin;
    return {
      range: `${compact(bin.from)}–${compact(bin.to)}`,
      count: bin.count,
      below: atOrAbove ? null : height,
      above: atOrAbove ? height : null,
    };
  });
}

// Sizes read as 1k or 2.5k. Values under 1,000 keep their digits.
function compact(value: number): string {
  if (Math.abs(value) < 1_000) return fmt(value);
  return `${Math.round(value / 100) / 10}k`;
}

// The bar height is log10(count + 1), so the label inverts it to show the real count.
function countOf(height: unknown): string {
  return height == null ? '' : fmt(Math.round(10 ** Number(height) - 1));
}

export function DistributionChart({
  histogram,
  distribution,
}: {
  histogram: Histogram;
  distribution: Distribution;
}) {
  if (histogram.samples === 0 || histogram.thresholdBin === null) {
    return <p className="text-sm text-muted-foreground">No samples in this window.</p>;
  }

  const unit = distribution.unit;
  const data = rows(histogram, histogram.thresholdBin);
  const atOrAboveShare = Math.round((histogram.atOrAboveThreshold / histogram.samples) * 100);

  return (
    <figure className="mb-4">
      <p className="mb-2 text-sm text-muted-foreground">
        Threshold {compact(distribution.threshold)} {unit}. Bar height is logarithmic, and labels show sample counts.
        Bars switch color at the threshold.
      </p>
      <ChartContainer config={chartConfig} className="aspect-auto h-52 w-full">
        <BarChart data={data} margin={{ top: 20 }} accessibilityLayer>
          <XAxis dataKey="range" interval={0} tickLine={false} axisLine={false} tickMargin={10} />
          <YAxis hide />
          <ChartTooltip
            cursor={false}
            content={
              <ChartTooltipContent
                labelFormatter={(_label, payload) => {
                  const row = payload?.[0]?.payload as Row | undefined;
                  return row ? `${row.range} ${unit}` : '';
                }}
                formatter={(_value, _name, item) => <span>{fmt(Number(item.payload?.count))} samples</span>}
              />
            }
          />
          <Bar dataKey="below" stackId="bins" fill="var(--color-below)" radius={4} isAnimationActive={false}>
            <LabelList position="top" offset={8} className="fill-foreground" fontSize={12} formatter={countOf} />
          </Bar>
          <Bar dataKey="above" stackId="bins" fill="var(--color-above)" radius={4} isAnimationActive={false}>
            <LabelList position="top" offset={8} className="fill-foreground" fontSize={12} formatter={countOf} />
          </Bar>
          <ChartLegend content={<ChartLegendContent />} />
        </BarChart>
      </ChartContainer>
      <figcaption className="mt-2 text-sm text-muted-foreground">
        {fmt(histogram.samples)} samples, {distribution.population.toLowerCase()}. Median{' '}
        {compact(histogram.median ?? 0)} {unit}. {fmt(histogram.atOrAboveThreshold)} ({atOrAboveShare}%) at or
        above the threshold. The axis ends at {compact(histogram.axisMax)} {unit}.
        {histogram.overflow > 0 && ` ${fmt(histogram.overflow)} above it are not drawn.`}
      </figcaption>
      <details className="mt-2 text-sm">
        <summary className="cursor-pointer text-muted-foreground">Table view</summary>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Range ({unit})</TableHead>
              <TableHead className="text-right">Samples</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((row) => (
              <TableRow key={row.range}>
                <TableCell className="tabular-nums">{row.range}</TableCell>
                <TableCell className="text-right tabular-nums">{fmt(row.count)}</TableCell>
              </TableRow>
            ))}
            {histogram.overflow > 0 && (
              <TableRow>
                <TableCell className="tabular-nums">Above {compact(histogram.axisMax)}</TableCell>
                <TableCell className="text-right tabular-nums">{fmt(histogram.overflow)}</TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </details>
    </figure>
  );
}
