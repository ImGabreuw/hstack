import type { Histogram } from '@hstack/contracts/report';

const BIN_COUNT = 12;

// The axis is BIN_COUNT bins of equal width, and the threshold is the left edge of bin `thresholdBin`.
// So the bars from the threshold up are whole bins, and their count matches atOrAboveThreshold.
// The axis covers the 99th percentile and 1.5 times the threshold when it can. When the threshold is a
// whole number of thousands, the bin width is a whole number of thousands too, so the labels read 1k, 2k.
// If no bin count fits, the axis ends at 12 times the threshold, and larger samples count as overflow.
export function histogram(values: number[], threshold: number): Histogram {
  const sorted = [...values].sort((a, b) => a - b);
  const samples = sorted.length;
  if (samples === 0) {
    return {
      bins: [],
      overflow: 0,
      samples: 0,
      median: null,
      atOrAboveThreshold: 0,
      axisMax: threshold,
      thresholdBin: null,
    };
  }

  const p99 = sorted[Math.ceil(samples * 0.99) - 1]!;
  const needed = Math.max(p99, threshold * 1.5, 1);
  const thresholdBin = binsPerThreshold(threshold, needed);
  const axisMax = (BIN_COUNT * threshold) / thresholdBin;
  const bins = Array.from({ length: BIN_COUNT }, (_, index) => ({
    from: (index * threshold) / thresholdBin,
    to: ((index + 1) * threshold) / thresholdBin,
    count: 0,
  }));

  let overflow = 0;
  for (const value of sorted) {
    if (value > axisMax) {
      overflow += 1;
      continue;
    }
    // Multiplying before dividing keeps a value equal to the threshold on its bin edge.
    const index = Math.min(BIN_COUNT - 1, Math.floor((value * thresholdBin) / threshold));
    bins[index]!.count += 1;
  }

  return {
    bins,
    overflow,
    samples,
    median: sorted[Math.ceil(samples / 2) - 1]!,
    atOrAboveThreshold: sorted.filter((value) => value >= threshold).length,
    axisMax,
    thresholdBin,
  };
}

// The largest bin count that covers `needed` and keeps the bin width at a whole number of thousands.
// When the threshold is not a whole number of thousands, or no count above 1 gives whole thousands,
// the largest count that covers `needed` is used.
function binsPerThreshold(threshold: number, needed: number): number {
  const limit = Math.max(1, Math.floor((BIN_COUNT * threshold) / needed));
  const thousands = threshold / 1000;
  if (Number.isInteger(thousands)) {
    for (let count = limit; count > 1; count -= 1) {
      if (Number.isInteger(thousands / count)) return count;
    }
  }
  return limit;
}
