import { expect, test } from 'bun:test';
import { histogram } from '../src/histogram.ts';

test('an empty sample has no bins and no median', () => {
  expect(histogram([], 60_000)).toEqual({
    bins: [],
    overflow: 0,
    samples: 0,
    median: null,
    atOrAboveThreshold: 0,
    axisMax: 60_000,
    thresholdBin: null,
  });
});

test('the axis ends at the 99th percentile and bins count each value once', () => {
  // Sorted: 10, 20, 30, 120. The 99th percentile is 120, so the threshold spans six bins of 10.
  const result = histogram([10, 20, 30, 120], 60);

  expect(result.axisMax).toBe(120);
  expect(result.thresholdBin).toBe(6);
  expect(result.bins).toHaveLength(12);
  expect(result.bins[1]).toEqual({ from: 10, to: 20, count: 1 });
  expect(result.bins[2]).toEqual({ from: 20, to: 30, count: 1 });
  expect(result.bins[3]).toEqual({ from: 30, to: 40, count: 1 });
  // The value at the axis end falls in the last bin, not in overflow.
  expect(result.bins[11]).toEqual({ from: 110, to: 120, count: 1 });
  expect(result.overflow).toBe(0);
  expect(result.median).toBe(20);
  expect(result.atOrAboveThreshold).toBe(1);
});

test('the threshold is the left edge of a bin of whole thousands, and the bins from it up hold the samples at or above it', () => {
  // The 99th percentile is 9,000. Five bins of 1,000 cover it, and the threshold is the edge of bin 5.
  const result = histogram([5_000, 9_000], 5_000);

  expect(result.thresholdBin).toBe(5);
  expect(result.axisMax).toBe(12_000);
  expect(result.bins[5]).toEqual({ from: 5_000, to: 6_000, count: 1 });
  expect(result.bins[9]!.count).toBe(1);
  expect(result.bins.slice(0, 5).every((bin) => bin.count === 0)).toBe(true);
  expect(result.atOrAboveThreshold).toBe(2);
});

test('values above twelve times the threshold count as overflow when the 99th percentile does not fit', () => {
  // One hundred samples 1 to 100. Twelve times the threshold is 60, so the threshold spans one bin
  // and values 61 to 100 are overflow.
  const values = Array.from({ length: 100 }, (_, index) => index + 1);
  const result = histogram(values, 5);

  expect(result.axisMax).toBe(60);
  expect(result.thresholdBin).toBe(1);
  expect(result.overflow).toBe(40);
  expect(result.bins.reduce((total, bin) => total + bin.count, 0)).toBe(60);
  expect(result.samples).toBe(100);
});

test('the axis extends past the threshold by half again when the samples are that small', () => {
  const result = histogram([1, 2, 3], 100);

  expect(result.axisMax).toBe(150);
  expect(result.thresholdBin).toBe(8);
  expect(result.overflow).toBe(0);
  expect(result.atOrAboveThreshold).toBe(0);
});
