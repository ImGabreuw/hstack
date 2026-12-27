import {
  readStdinRaw,
  resolveMaxStdin,
  writeHookResult,
} from '../../infrastructure/hook-input.ts';
import {
  buildPreToolUseAdditionalContext,
  combineAdditionalContext,
} from '../../core/protocol/build-pre-tool-feedback.ts';
import { run as runBlockNoVerify } from '../pre-tool-use/block-verification-bypass.ts';
import { run as runAutoTmuxDev } from '../pre-tool-use/run-development-server-in-tmux.ts';
import { run as runTmuxReminder } from '../pre-tool-use/remind-tmux-for-long-commands.ts';
import { run as runGitPushReminder } from '../pre-tool-use/remind-review-before-push.ts';
import { run as runCommitQuality } from '../../core/policies/quality/validate-commit-quality.ts';
import { run as runOperationEvidence } from '../pre-tool-use/require-operation-evidence.ts';
import { run as runBlockDestructiveOps } from '../pre-tool-use/block-destructive-operations.ts';
import { run as runCommandLog } from '../post-tool-use/record-shell-command.ts';
import { run as runPrCreated } from '../post-tool-use/record-pull-request.ts';
import { run as runBuildComplete } from '../post-tool-use/review-build-result.ts';
const PRE_BASH_HOOKS = [
  {
    id: 'pre:bash:block-verification-bypass',
    run: (rawInput: any) => runBlockNoVerify(rawInput),
  },
  {
    id: 'pre:bash:block-destructive-operations',
    run: (rawInput: any) => runBlockDestructiveOps(rawInput),
  },
  {
    id: 'pre:bash:tmux-reminder',
    run: (rawInput: any) => runTmuxReminder(rawInput),
  },
  {
    id: 'pre:bash:git-push-reminder',
    run: (rawInput: any) => runGitPushReminder(rawInput),
  },
  {
    id: 'pre:bash:commit-quality',
    run: (rawInput: any) => runCommitQuality(rawInput),
  },
  {
    id: 'pre:bash:require-operation-evidence',
    run: (rawInput: any) => runOperationEvidence(rawInput),
  },
  {
    id: 'pre:bash:run-development-server-in-tmux',
    run: (rawInput: any) => runAutoTmuxDev(rawInput),
  },
];
const POST_BASH_HOOKS = [
  {
    id: 'post:bash:command-log-audit',
    run: (rawInput: any) => runCommandLog(rawInput, 'audit'),
  },
  {
    id: 'post:bash:pr-created',
    run: (rawInput: any) => runPrCreated(rawInput),
  },
  {
    id: 'post:bash:build-complete',
    run: (rawInput: any) => runBuildComplete(rawInput),
  },
];
function normalizeHookResult(
  previousRaw: any,
  output: {
    stdout: any;
    exitCode: unknown;
    stderr: any;
    additionalContext: any;
  },
) {
  if (typeof output === 'string' || Buffer.isBuffer(output)) {
    return {
      raw: String(output),
      stderr: '',
      exitCode: 0,
    };
  }
  if (output && typeof output === 'object') {
    const nextRaw = Object.prototype.hasOwnProperty.call(
      output,
      'additionalContext',
    )
      ? previousRaw
      : Object.prototype.hasOwnProperty.call(output, 'stdout')
        ? String(output.stdout ?? '')
        : !Number.isInteger(output.exitCode) || output.exitCode === 0
          ? previousRaw
          : '';
    return {
      raw: nextRaw,
      stderr: typeof output.stderr === 'string' ? output.stderr : '',
      additionalContext: output.additionalContext,
      exitCode: Number.isInteger(output.exitCode) ? output.exitCode : 0,
    };
  }
  return {
    raw: previousRaw,
    stderr: '',
    exitCode: 0,
  };
}
function isPermissionDeny(raw: string) {
  if (typeof raw !== 'string' || !raw.includes('permissionDecision')) {
    return false;
  }
  try {
    const parsed = JSON.parse(raw);
    return Boolean(
      parsed &&
      parsed.hookSpecificOutput &&
      parsed.hookSpecificOutput.permissionDecision === 'deny',
    );
  } catch {
    return false;
  }
}
function runHooks(
  rawInput: any,
  hooks: { id: string; run: (rawInput: any) => any }[],
) {
  let currentRaw = rawInput;
  let rawModified = false;
  let stderr = '';
  let additionalContext = '';
  for (const hook of hooks) {
    try {
      const result = normalizeHookResult(currentRaw, hook.run(currentRaw));
      if (result.raw !== currentRaw) {
        rawModified = true;
      }
      currentRaw = result.raw;
      if (result.stderr) {
        stderr += result.stderr.endsWith('\n')
          ? result.stderr
          : `${result.stderr}\n`;
      }
      if (result.additionalContext) {
        additionalContext = combineAdditionalContext(
          additionalContext,
          result.additionalContext,
        );
      }
      if (
        result.exitCode === 0 &&
        rawModified &&
        isPermissionDeny(currentRaw)
      ) {
        return {
          output: currentRaw,
          stderr,
          additionalContext,
          exitCode: 0,
        };
      }
      if (result.exitCode !== 0) {
        return {
          output: rawModified ? currentRaw : '',
          stderr,
          additionalContext,
          exitCode: result.exitCode,
        };
      }
    } catch (error) {
      stderr += `[Hook] ${hook.id} failed: ${error instanceof Error ? error.message : String(error)}\n`;
    }
  }
  return {
    output: additionalContext
      ? buildPreToolUseAdditionalContext(additionalContext)
      : rawModified
        ? currentRaw
        : '',
    raw: currentRaw,
    stderr,
    additionalContext,
    exitCode: 0,
  };
}
function parseToolInput(raw: string) {
  try {
    const event = JSON.parse(raw);
    return event && typeof event.tool_input === 'object'
      ? event.tool_input
      : null;
  } catch {
    return null;
  }
}
function toPreToolUseOutput(
  rawInput: any,
  result:
    | {
        output: any;
        stderr: string;
        additionalContext: string;
        exitCode: any;
        raw?: never;
      }
    | {
        output: any;
        raw: any;
        stderr: string;
        additionalContext: string;
        exitCode: number;
      },
) {
  if (result.exitCode !== 0) return { ...result, output: '' };
  if (!result.output || isPermissionDeny(result.output)) return result;
  const original = parseToolInput(rawInput);
  const rewritten = parseToolInput(result.raw);
  if (!rewritten) return result;
  if (JSON.stringify(original) === JSON.stringify(rewritten)) {
    return result.additionalContext ? result : { ...result, output: '' };
  }
  const hookSpecificOutput = {
    hookEventName: 'PreToolUse',
    updatedInput: rewritten,
    ...(result.additionalContext
      ? { additionalContext: result.additionalContext }
      : {}),
  };
  return { ...result, output: JSON.stringify({ hookSpecificOutput }) };
}
function runPreBash(rawInput: any) {
  return toPreToolUseOutput(rawInput, runHooks(rawInput, PRE_BASH_HOOKS));
}
function runPostBash(rawInput: any) {
  return runHooks(rawInput, POST_BASH_HOOKS);
}
async function main() {
  const mode = process.argv[2];
  const { raw, truncated } = await readStdinRaw(process.stdin, {
    maxStdin: resolveMaxStdin(process.env.CLAUDE_HOOK_INPUT_MAX_BYTES),
  });
  if (truncated) {
    const blocking = mode !== 'post';
    process.stderr.write(
      `[Hook] incomplete stdin for dispatch-shell-command-hooks ${blocking ? 'pre' : 'post'}; ` +
        (blocking
          ? 'blocking because safety checks require the complete request\n'
          : 'skipping post-Bash hooks\n'),
    );
    process.exitCode = blocking ? 2 : 0;
    return;
  }
  const result = mode === 'post' ? runPostBash(raw) : runPreBash(raw);
  writeHookResult(raw, result);
}
if (import.meta.main) {
  main().catch((error) => {
    process.stderr.write(
      `[Hook] dispatch-shell-command-hooks failed: ${error.message}\n`,
    );
    process.exitCode = process.argv[2] === 'post' ? 0 : 2;
  });
}
export { PRE_BASH_HOOKS, POST_BASH_HOOKS, runPreBash, runPostBash };
