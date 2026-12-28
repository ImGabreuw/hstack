import type { HandlerResult } from '../../infrastructure/hook-input.ts';
interface DispatchOptions {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  toolName?: string;
  truncated?: boolean;
  hookListOverride?: DispatchHook[];
}
interface DispatchHook {
  id: string;
  matcher: string;
  run: (
    raw: string,
    options: {
      hookId: string;
      cwd: string;
      env: NodeJS.ProcessEnv;
      hookEventName: string;
      toolName: string;
      truncated: boolean;
      maxStdin: number;
    },
  ) => HandlerResult | string;
}
import { StringDecoder } from 'node:string_decoder';
import {
  readStdinRaw as readBoundedStdin,
  resolveMaxStdin,
  writeHookResult,
} from '../../infrastructure/hook-input.ts';
import { installHookWatchdog } from '../../infrastructure/hook-watchdog.ts';
import { runPostBash } from '../shared/dispatch-shell-command-hooks.ts';
import { run as runQualityGate } from './check-code-quality.ts';
import { run as runDesignQualityCheck } from './design-quality-check.ts';
import { run as runPostEditAccumulator } from './collect-edited-files.ts';
import { run as runConsoleWarn } from './warn-debug-logging.ts';
import { run as runGovernanceCapture } from '../shared/record-governance-events.ts';
import { run as runMetricsBridge } from './update-session-metrics.ts';
import { run as runContextMonitor } from './monitor-context-usage.ts';
import { run as runSkillRunTracker } from '../shared/record-skill-execution.ts';
import { run as runHookRules } from '../shared/evaluate-local-hook-rules.ts';
import { createHookContextScanner } from '../../core/protocol/hook-input-limits.ts';
const MAX_STDIN = resolveMaxStdin(process.env.CLAUDE_HOOK_INPUT_MAX_BYTES, {
  writeDiagnostic: (message: string | Uint8Array<ArrayBufferLike>) =>
    process.stderr.write(message),
});
const UPSTREAM_TRUNCATED = /^(1|true|yes)$/i.test(
  String(process.env.CLAUDE_HOOK_INPUT_TRUNCATED_UPSTREAM || ''),
);
const SYNC_HOOKS = [
  {
    id: 'post:evaluate-local-hook-rules',
    matcher: '*',
    run(raw: string, options: {} | undefined) {
      const result = runHookRules(raw, options);
      return result.stdout === raw ? { ...result, stdout: '' } : result;
    },
  },
  {
    id: 'post:edit:design-quality-check',
    matcher: 'Edit|Write|MultiEdit',
    run: runDesignQualityCheck,
  },
  {
    id: 'post:edit:accumulator',
    matcher: 'Edit|Write|MultiEdit',
    run: runPostEditAccumulator,
  },
  { id: 'post:edit:console-warn', matcher: 'Edit', run: runConsoleWarn },
  {
    id: 'post:record-governance-events',
    matcher: 'Bash|Write|Edit|MultiEdit',
    run: runGovernanceCapture,
  },
  { id: 'post:update-session-metrics', matcher: '*', run: runMetricsBridge },
  { id: 'post:monitor-context-usage', matcher: '*', run: runContextMonitor },
];
const ASYNC_HOOKS = [
  {
    id: 'post:bash:dispatcher',
    matcher: 'Bash',
    run(raw: any) {
      const result = runPostBash(raw);
      return {
        stdout: result.output,
        stderr: result.stderr,
        exitCode: result.exitCode,
      };
    },
  },
  {
    id: 'post:check-code-quality',
    matcher: 'Edit|Write|MultiEdit',
    run: runQualityGate,
  },
  { id: 'post:skill:track', matcher: 'Skill', run: runSkillRunTracker },
];
function matchesTool(matcher: string, toolName: any) {
  const normalizedToolName = String(toolName || '').toLowerCase();
  return (
    matcher === '*' ||
    String(matcher || '')
      .split('|')
      .map((value) => value.trim())
      .filter(Boolean)
      .some((value) => value.toLowerCase() === normalizedToolName)
  );
}
function extractToolName(raw: string) {
  try {
    return String(JSON.parse(raw)?.tool_name || '');
  } catch {
    return '';
  }
}
function normalizeResult(
  raw: string,
  output: HandlerResult | string | Buffer | null | undefined,
) {
  if (typeof output === 'string' || Buffer.isBuffer(output)) {
    const stdout = String(output);
    return { stdout: stdout !== raw ? stdout : '', stderr: '', exitCode: 0 };
  }
  if (!output || typeof output !== 'object') {
    return { stdout: '', stderr: '', exitCode: 0 };
  }
  let stdout = '';
  if (Object.prototype.hasOwnProperty.call(output, 'stdout')) {
    stdout = String(output.stdout ?? '');
  } else if (Object.prototype.hasOwnProperty.call(output, 'output')) {
    stdout = String(output.output ?? '');
  } else if (
    Object.prototype.hasOwnProperty.call(output, 'additionalContext')
  ) {
    stdout = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PostToolUse',
        additionalContext: String(output.additionalContext ?? ''),
      },
    });
  }
  return {
    stdout: stdout !== raw ? stdout : '',
    stderr: typeof output.stderr === 'string' ? output.stderr : '',
    exitCode: Number.isInteger(output.exitCode) ? output.exitCode : 0,
  };
}
function appendLine(current: string, next: string) {
  if (!next) return current;
  return current + (String(next).endsWith('\n') ? String(next) : `${next}\n`);
}
function parseStructuredOutput(stdout: string) {
  try {
    const parsed = JSON.parse(stdout);
    const output = parsed?.hookSpecificOutput;
    if (parsed?.decision === 'block' && typeof parsed.reason === 'string') {
      return {
        isBlocked: true,
        blockReason: parsed.reason,
        additionalContext:
          output?.hookEventName === 'PostToolUse' &&
          typeof output.additionalContext === 'string'
            ? output.additionalContext
            : '',
      };
    }
    if (output?.hookEventName !== 'PostToolUse') return null;
    if (typeof output.additionalContext !== 'string') return null;
    return {
      isBlocked: false,
      blockReason: null,
      additionalContext: output.additionalContext,
    };
  } catch {
    return null;
  }
}
function mergeBlockingOutputs(outputs: any[], structured: any[]) {
  const blockOutputs = structured.filter(
    (output: { isBlocked: any }) => output?.isBlocked,
  );
  const contexts = structured
    .filter((output: null) => output !== null)
    .map((output: { additionalContext: any }) => output.additionalContext)
    .filter(Boolean);
  const blocked: {
    decision: string;
    reason: string;
    hookSpecificOutput?: { hookEventName: string; additionalContext: string };
  } = {
    decision: 'block',
    reason: blockOutputs
      .map((output: { blockReason: any }) => output.blockReason)
      .join('\n\n'),
  };
  if (contexts.length > 0) {
    blocked.hookSpecificOutput = {
      hookEventName: 'PostToolUse',
      additionalContext: contexts.join('\n'),
    };
  }
  const rawOutputIds = outputs
    .filter((_output: any, index: number) => structured[index] === null)
    .map((output: { id: any }) => output.id);
  return {
    stdout: JSON.stringify(blocked),
    warning:
      rawOutputIds.length > 0
        ? '[Hook] raw stdout from ' +
          rawOutputIds.join(', ') +
          ' dropped in favor of a blocking decision'
        : '',
  };
}
function mergeHookStdout(outputs: any[]) {
  if (outputs.length === 0) return { stdout: '', warning: '' };
  if (outputs.length === 1) return { stdout: outputs[0].stdout, warning: '' };
  const structured = outputs.map((output: { stdout: any }) =>
    parseStructuredOutput(output.stdout),
  );
  const blockOutputs = structured.filter((output) => output?.isBlocked);
  if (blockOutputs.length > 0) {
    return mergeBlockingOutputs(outputs, structured);
  }
  if (structured.every((output) => output !== null)) {
    const contexts = structured
      .map((output: { additionalContext: any }) => output.additionalContext)
      .filter(Boolean);
    const mergedOutput: {
      hookSpecificOutput?: { hookEventName: string; additionalContext: string };
    } = {};
    if (contexts.length > 0) {
      mergedOutput.hookSpecificOutput = {
        hookEventName: 'PostToolUse',
        additionalContext: contexts.join('\n'),
      };
    }
    return {
      stdout: JSON.stringify(mergedOutput),
      warning: '',
    };
  }
  const kept = outputs[outputs.length - 1];
  const dropped = outputs
    .slice(0, -1)
    .map((output: { id: any }) => output.id)
    .join(', ');
  return {
    stdout: kept.stdout,
    warning: `[Hook] stdout from ${dropped} dropped in favor of ${kept.id}; raw stdout cannot be merged`,
  };
}
function runHooks(
  raw: string,
  hooks: DispatchHook[],
  options: DispatchOptions = {},
) {
  const env = options.env || process.env;
  const toolName = options.toolName ?? extractToolName(raw);
  const outputs = [];
  let stderr = '';
  let exitCode = 0;
  for (const hook of hooks) {
    const hookRaw = raw;
    const hookToolName = toolName;
    if (!matchesTool(hook.matcher, hookToolName)) continue;
    try {
      const result = normalizeResult(
        hookRaw,
        hook.run(hookRaw, {
          hookId: hook.id,
          cwd: options.cwd || process.cwd(),
          env,
          hookEventName: 'PostToolUse',
          toolName: hookToolName,
          truncated: options.truncated === true,
          maxStdin: MAX_STDIN,
        }),
      );
      if (result.stdout) outputs.push({ id: hook.id, stdout: result.stdout });
      stderr = appendLine(stderr, result.stderr);
      if (result.exitCode !== 0) {
        if (exitCode === 0) exitCode = result.exitCode!;
        stderr = appendLine(
          stderr,
          `[Hook] ${hook.id} exited with code ${result.exitCode}; continuing`,
        );
      }
    } catch (error) {
      stderr = appendLine(
        stderr,
        `[Hook] ${hook.id} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  const merged = mergeHookStdout(outputs);
  if (merged.warning) stderr = appendLine(stderr, merged.warning);
  const mergedDecision = parseStructuredOutput(merged.stdout);
  const finalExitCode = mergedDecision?.isBlocked ? 0 : exitCode;
  return { stdout: merged.stdout, stderr, exitCode: finalExitCode };
}
function readStdinRaw() {
  const contextDecoder = new StringDecoder('utf8');
  const contextScanner = createHookContextScanner();
  return readBoundedStdin(process.stdin, {
    maxStdin: MAX_STDIN,
    truncated: UPSTREAM_TRUNCATED,
    onChunk: (buffer: string | NodeJS.ArrayBufferView<ArrayBufferLike>) =>
      contextScanner.push(contextDecoder.write(buffer)),
  }).then((result) => {
    contextScanner.push(contextDecoder.end());
    return { ...result, hookContext: contextScanner.context };
  });
}
function resolveMainStdout(
  _raw: any,
  result: { stdout: any; stderr?: string; exitCode?: number },
  _options: DispatchOptions = {},
) {
  return result.stdout || '';
}
async function main(options: DispatchOptions = {}) {
  const mode = process.argv[2] === 'async' ? 'async' : 'sync';
  const { raw, truncated, hookContext } = await readStdinRaw();
  const hooks =
    options.hookListOverride || (mode === 'async' ? ASYNC_HOOKS : SYNC_HOOKS);
  const result = runHooks(raw, hooks as unknown as DispatchHook[], {
    truncated,
    ...(truncated && hookContext.toolName
      ? { toolName: hookContext.toolName }
      : {}),
  });
  if (truncated) {
    process.stderr.write(
      `[Hook] stdin exceeded ${MAX_STDIN} bytes for PostToolUse ${mode}; suppressing pass-through\n`,
    );
  }
  const stdout = resolveMainStdout(raw, result, { truncated });
  writeHookResult(raw, { ...result, stdout });
}
function cli(options: DispatchOptions = {}) {
  installHookWatchdog({ label: 'PostToolUse dispatcher' });
  main(options).catch((error) => {
    process.stderr.write(
      `[Hook] PostToolUse dispatcher failed: ${error.message}\n`,
    );
    process.exitCode = 0;
  });
}
if (import.meta.main) cli();
export {
  ASYNC_HOOKS,
  SYNC_HOOKS,
  cli,
  matchesTool,
  main,
  mergeBlockingOutputs,
  mergeHookStdout,
  normalizeResult,
  resolveMainStdout,
  runHooks,
};
