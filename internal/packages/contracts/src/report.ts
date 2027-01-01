import type { DetectorName } from './findings.ts';

export type ReportFinding = {
  findingId: string;
  sessionId: string | null;
  sessionTitle: string | null;
  componentName: string | null;
  occurrences: number;
  estimatedTokens: number | null;
  windowStart: number;
  windowEnd: number;
  evidence: Record<string, string | number>;
};

// Equal-width bins from 0 to axisMax. Values above axisMax count in overflow. The threshold is the left
// edge of bins[thresholdBin], so bins from thresholdBin up hold the samples at or above the threshold.
// Null when there are no samples.
export type Histogram = {
  bins: { from: number; to: number; count: number }[];
  overflow: number;
  samples: number;
  median: number | null;
  atOrAboveThreshold: number;
  axisMax: number;
  thresholdBin: number | null;
};

export type ReportDetector = {
  name: DetectorName;
  findings: number;
  // Null when no finding has a size, so a sum would read as a measured zero.
  estimatedTokens: number | null;
  // Largest estimates first, at most 10.
  top: ReportFinding[];
  // Null for detectors without a measured threshold.
  histogram: Histogram | null;
};

export type Report = {
  detectors: ReportDetector[];
};
