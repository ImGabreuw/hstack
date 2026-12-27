import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { config } from '@harness/utils/config';
import { obj, str } from '@harness/utils/telemetry';
import { Store } from '@harness/storage/bun';
import {
  recordContextSample,
  writeQuotaSample,
} from '@harness/storage/telemetry';
import type { ContextSample, QuotaSample } from '@harness/contracts/telemetry';

// Status line input is untrusted JSON from Claude Code. It is parsed once here into a typed model.
type Window = { used: number; resetsAt: number };

export type StatusInput = {
  sessionId: string | null;
  modelName: string | null;
  model: string | null;
  contextUsed: number | null;
  contextWindowSize: number | null;
  totalInput: number | null;
  cacheRead: number | null;
  cacheCreation: number | null;
  fiveHour: Window | null;
  sevenDay: Window | null;
};

const num = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;

const percentage = (value: unknown): number | null => {
  const parsed = num(value);
  return parsed !== null && parsed >= 0 && parsed <= 100 ? parsed : null;
};

// resets_at is epoch seconds in the documented input; stored and compared in milliseconds.
function windowOf(value: unknown): Window | null {
  const window = obj(value);
  const used = percentage(window.used_percentage);
  const resetsAt = num(window.resets_at);
  return used === null || resetsAt === null
    ? null
    : { used, resetsAt: resetsAt * 1000 };
}

export function parseStatusInput(value: unknown): StatusInput {
  const root = obj(value);
  const model = obj(root.model);
  const contextWindow = obj(root.context_window);
  const usage = obj(contextWindow.current_usage);
  const limits = obj(root.rate_limits);
  return {
    sessionId: str(root.session_id),
    modelName: str(model.display_name),
    model: str(model.id),
    contextUsed: percentage(contextWindow.used_percentage),
    contextWindowSize: num(contextWindow.context_window_size),
    totalInput: num(contextWindow.total_input_tokens),
    cacheRead: num(usage.cache_read_input_tokens),
    cacheCreation: num(usage.cache_creation_input_tokens),
    fiveHour: windowOf(limits.five_hour),
    sevenDay: windowOf(limits.seven_day),
  };
}

// A window whose reset time has passed is unknown, not zero.
const liveWindow = (window: Window | null, now: number) =>
  window && window.resetsAt > now ? window : null;

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('en-GB', {
    hour: '2-digit',
    minute: '2-digit',
  });
}

function windowText(label: string, window: Window | null, now: number): string {
  const live = liveWindow(window, now);
  if (!live) return `${label} —`;
  return `${label} ${Math.round(live.used)}% ↺${clock(live.resetsAt)}`;
}

export function formatStatusLine(input: StatusInput, now: number): string {
  const context =
    input.contextUsed === null
      ? 'ctx —'
      : `ctx ${Math.round(input.contextUsed)}%`;
  return [
    input.modelName ?? 'Claude',
    context,
    windowText('5h', input.fiveHour, now),
    windowText('7d', input.sevenDay, now),
  ].join(' · ');
}

// Only valid, unexpired windows become samples. The profile is fixed until multiple local profiles exist.
export function samplesFrom(
  input: StatusInput,
  observedAt: number,
): { quotas: QuotaSample[]; context: ContextSample | null } {
  const quotas: QuotaSample[] = [];
  const add = (window: 'five_hour' | 'seven_day', value: Window | null) => {
    const live = liveWindow(value, observedAt);
    if (live)
      quotas.push({
        profile: 'default',
        window,
        usedPercentage: live.used,
        resetsAt: live.resetsAt,
        observedAt,
      });
  };
  add('five_hour', input.fiveHour);
  add('seven_day', input.sevenDay);

  const context =
    input.sessionId && input.contextUsed !== null
      ? {
          session: input.sessionId,
          observedAt,
          model: input.model,
          usedPercentage: input.contextUsed,
          windowSize: input.contextWindowSize,
          totalInput: input.totalInput,
          cacheRead: input.cacheRead,
          cacheCreation: input.cacheCreation,
        }
      : null;

  return { quotas, context };
}

// Fail open: a locked, missing or disabled database never prevents the status line from rendering.
function persist(input: StatusInput, observedAt: number): void {
  const settings = config();
  if (!settings.telemetryEnabled) return;
  let store: Store | undefined;
  let outcome = 'ok';
  try {
    store = new Store(settings.stateDir);
    const samples = samplesFrom(input, observedAt);
    for (const quota of samples.quotas) writeQuotaSample(store, quota);
    if (samples.context) recordContextSample(store, samples.context);
    outcome = `quotas=${samples.quotas.length} context=${samples.context ? 1 : 0}`;
  } catch (error) {
    outcome = `error=${String(error)}`;
  } finally {
    store?.close();
    // TEMPORARY diagnostic: field presence and outcome only, no session content.
    appendFileSync(
      join(settings.stateDir, 'statusline-debug.log'),
      `${new Date(observedAt).toISOString()} context=${input.contextUsed !== null} sessionId=${input.sessionId !== null} fiveHour=${input.fiveHour !== null} sevenDay=${input.sevenDay !== null} -> ${outcome}\n`,
      { mode: 0o600 },
    );
  }
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const input = parseStatusInput(parseJson(await Bun.stdin.text()));
  const now = Date.now();
  persist(input, now);
  process.stdout.write(`${formatStatusLine(input, now)}\n`);
}

if (import.meta.main) {
  main().catch(() => process.exit(0));
}
