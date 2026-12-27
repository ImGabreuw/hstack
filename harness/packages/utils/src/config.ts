import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

const off = (value: string | undefined): boolean =>
  /^(0|off|false|disabled)$/i.test(value ?? '');

function integer(
  value: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (!value || !/^\d+$/.test(value)) {
    return fallback;
  }

  const n = Number(value);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
}

export function config(env: NodeJS.ProcessEnv = process.env) {
  // CLAUDE_PLUGIN_DATA is ignored on purpose: only hooks receive it, and they must share one database
  // with the collector service and the Explorer, which run outside Claude Code.
  const base =
    env.HARNESS_STATE_DIR ||
    join(env.XDG_STATE_HOME || join(homedir(), '.local/state'), 'harness-bun');

  return {
    stateDir: resolve(base),
    maxInput: Math.min(
      integer(
        env.HARNESS_INPUT_MAX_BYTES ?? env.CLAUDE_HOOK_INPUT_MAX_BYTES,
        1024 * 1024,
        1,
        Number.MAX_SAFE_INTEGER,
      ),
      1024 * 1024,
    ),

    inputIdleMs: integer(
      env.CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS,
      3000,
      0,
      2147483647,
    ),

    maxContext: integer(env.HARNESS_SESSION_START_MAX_CHARS, 8000, 0, 20000),
    contextEnabled: !off(env.HARNESS_SESSION_START_CONTEXT),

    memoryEnabled: !off(env.HARNESS_MEMORY),
    telemetryEnabled: !off(env.HARNESS_TELEMETRY),
    telemetryRetentionDays: integer(
      env.HARNESS_TELEMETRY_RETENTION_DAYS,
      90,
      1,
      3650,
    ),

    recordPrompts: env.HARNESS_CAPTURE_PROMPTS === '1',
    retentionDays: integer(env.HARNESS_RETENTION_DAYS, 30, 1, 3650),
  };
}

export type Settings = ReturnType<typeof config>;
