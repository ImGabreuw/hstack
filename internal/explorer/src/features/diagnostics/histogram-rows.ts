import type { Histogram } from '@hstack/contracts/report';
import { compact } from './format.ts';

export type HistogramRow = {
  range: string;
  count: number;
  // Bar height on the log scale. Each row sets one of these, and the other stays null, so
  // the two series do not stack on the same bin.
  below: number | null;
  above: number | null;
};

// Each bin becomes one row. Bins from thresholdBin up hold the samples at or
// above the threshold.
export function histogramRows(histogram: Histogram): HistogramRow[] {
  const thresholdBin = histogram.thresholdBin ?? 0;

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
