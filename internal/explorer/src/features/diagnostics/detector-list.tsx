import { detectors, type DetectorName } from '@hstack/contracts/findings';
import type { ReportDetector } from '@hstack/contracts/report';
import { Icon, type IconName } from '../../components/ui/icon.tsx';
import { fmt } from '../../types.ts';
import { compact } from './format.ts';

const detectorIcons: Record<DetectorName, IconName> = {
  listed_never_invoked: 'skill',
  large_tool_result_kept: 'tool',
  file_reread_unchanged: 'file',
  cache_rebuilt_mid_session: 'refresh',
  heavy_initial_context: 'compact',
  heavy_auxiliary_requests: 'agent',
  verbose_hook_context: 'hook',
  prolonged_high_context: 'gauge',
  repeated_tool_failure: 'alert',
};

// Most tokens at stake first, then most findings.
export function byImpact(a: ReportDetector, b: ReportDetector): number {
  return (
    (b.estimatedTokens ?? 0) - (a.estimatedTokens ?? 0) ||
    b.findings - a.findings
  );
}

export function DetectorList({
  detectors: ranked,
  selected,
  onSelect,
}: {
  detectors: ReportDetector[];
  selected: DetectorName;
  onSelect: (name: DetectorName) => void;
}) {
  const largest = Math.max(1, ...ranked.map((d) => d.estimatedTokens ?? 0));

  return (
    <ul aria-label="Checks" className="grid gap-2">
      {ranked.map((detector) => (
        <li key={detector.name}>
          <DetectorButton
            detector={detector}
            largest={largest}
            selected={detector.name === selected}
            onSelect={() => onSelect(detector.name)}
          />
        </li>
      ))}
    </ul>
  );
}

function DetectorButton({
  detector,
  largest,
  selected,
  onSelect,
}: {
  detector: ReportDetector;
  largest: number;
  selected: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={`w-full rounded-lg border p-3 text-left transition-colors focus-visible:outline-2 focus-visible:outline-ring ${
        selected
          ? 'border-primary bg-accent/40'
          : 'border-border bg-card hover:bg-muted'
      }`}
    >
      <Title detector={detector} />
      {detector.estimatedTokens !== null && (
        <Bar tokens={detector.estimatedTokens} largest={largest} />
      )}
    </button>
  );
}

function Title({ detector }: { detector: ReportDetector }) {
  const flagged = detector.findings > 0;

  return (
    <span className="flex items-center gap-2 text-sm">
      <Icon
        className={`size-4 shrink-0 ${flagged ? 'text-primary' : 'text-muted-foreground'}`}
        name={detectorIcons[detector.name]}
      />
      <span className="min-w-0 flex-1 truncate font-medium">
        {detectors[detector.name].label}
      </span>
      {flagged ? (
        <span className="rounded-full bg-primary/15 px-2 text-xs font-semibold tabular-nums">
          {fmt(detector.findings)}
          <span className="sr-only"> findings</span>
        </span>
      ) : (
        <>
          <Icon className="size-4 text-primary" name="ok" />
          <span className="sr-only">No findings</span>
        </>
      )}
    </span>
  );
}

function Bar({ tokens, largest }: { tokens: number; largest: number }) {
  return (
    <span className="mt-2 flex items-center gap-2">
      <span
        aria-hidden
        className="h-1.5 flex-1 overflow-hidden rounded-full bg-muted"
      >
        <span
          className="block h-full min-w-1 rounded-full bg-primary"
          style={{ width: `${(tokens / largest) * 100}%` }}
        />
      </span>
      <span className="w-16 text-right text-xs tabular-nums text-muted-foreground">
        ≤ {compact(tokens)}
      </span>
    </span>
  );
}
