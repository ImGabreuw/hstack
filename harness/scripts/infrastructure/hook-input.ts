export interface HookReadOptions {
  maxStdin?: number;
  idleTimeoutMs?: number;
  truncated?: boolean;
  onChunk?: (buffer: Buffer) => void;
  writeDiagnostic?: (message: string) => unknown;
}
export interface HandlerResult {
  stdout?: string;
  stderr?: string;
  output?: string;
  exitCode?: number;
  additionalContext?: unknown;
}
interface HookWireOutput {
  hookSpecificOutput?: { hookEventName?: string; additionalContext?: string };
  systemMessage?: string;
  decision?: string;
  reason?: string;
}
import { StringDecoder } from 'node:string_decoder';
const DEFAULT_MAX_STDIN = 1024 * 1024;
const DEFAULT_STDIN_IDLE_TIMEOUT_MS = 3000;
const MAX_STDIN_IDLE_TIMEOUT_MS = 2 ** 31 - 1;
function resolveMaxStdin(
  value: string | undefined,
  options: HookReadOptions = {},
) {
  const writeDiagnostic = options.writeDiagnostic || (() => {});
  if (value === undefined || value === '') return DEFAULT_MAX_STDIN;
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    writeDiagnostic(
      '[Hook] CLAUDE_HOOK_INPUT_MAX_BYTES must be a positive safe integer; using the 1 MiB default\n',
    );
    return DEFAULT_MAX_STDIN;
  }
  if (parsed > DEFAULT_MAX_STDIN) {
    writeDiagnostic(
      '[Hook] CLAUDE_HOOK_INPUT_MAX_BYTES exceeds the 1 MiB safety maximum; clamping to 1 MiB\n',
    );
    return DEFAULT_MAX_STDIN;
  }
  return parsed;
}
function resolveStdinIdleTimeout(
  value: string | undefined,
  options: HookReadOptions = {},
) {
  const writeDiagnostic = options.writeDiagnostic || (() => {});
  const text = value === undefined ? '' : String(value).trim();
  if (text === '') return DEFAULT_STDIN_IDLE_TIMEOUT_MS;
  const parsed = Number(text);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    writeDiagnostic(
      '[Hook] CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS must be a non-negative safe integer; using the 3000 ms default\n',
    );
    return DEFAULT_STDIN_IDLE_TIMEOUT_MS;
  }
  if (parsed > MAX_STDIN_IDLE_TIMEOUT_MS) {
    writeDiagnostic(
      `[Hook] CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS exceeds the ${MAX_STDIN_IDLE_TIMEOUT_MS} ms timer maximum; clamping to it\n`,
    );
    return MAX_STDIN_IDLE_TIMEOUT_MS;
  }
  return parsed;
}
function isCompleteJsonObject(text: string) {
  try {
    const parsed = JSON.parse(text);
    return (
      parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
    );
  } catch {
    return false;
  }
}
function readStdinRaw(stream = process.stdin, options: HookReadOptions = {}) {
  const maxStdin = options.maxStdin || DEFAULT_MAX_STDIN;
  const writeDiagnostic =
    options.writeDiagnostic ||
    (stream === process.stdin
      ? (message: string | Uint8Array<ArrayBufferLike>) =>
          process.stderr.write(message)
      : () => {});
  const idleTimeoutMs =
    options.idleTimeoutMs === undefined
      ? resolveStdinIdleTimeout(process.env.CLAUDE_HOOK_INPUT_IDLE_TIMEOUT_MS, {
          writeDiagnostic,
        })
      : options.idleTimeoutMs;
  const decoder = new StringDecoder('utf8');
  let raw = '';
  let acceptedBytes = 0;
  let truncated = options.truncated === true;
  return new Promise<{ raw: string; truncated: boolean }>((resolve) => {
    let settled = false;
    let idleTimer: ReturnType<typeof setTimeout> | null = null;
    const clearIdleTimer = () => {
      if (idleTimer) clearTimeout(idleTimer);
      idleTimer = null;
    };
    const armIdleTimer = () => {
      if (!(idleTimeoutMs > 0)) return;
      clearIdleTimer();
      idleTimer = setTimeout(onIdleTimeout, idleTimeoutMs);
      if (typeof idleTimer.unref === 'function') idleTimer.unref();
    };
    const onData = (chunk: Buffer | string) => {
      armIdleTimer();
      const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      if (typeof options.onChunk === 'function') options.onChunk(buffer);
      const remaining = Math.max(0, maxStdin - acceptedBytes);
      const accepted = buffer.subarray(0, remaining);
      if (accepted.length > 0) {
        raw += decoder.write(accepted);
        acceptedBytes += accepted.length;
      }
      if (accepted.length < buffer.length) truncated = true;
    };
    const finish = () => {
      if (settled) return;
      settled = true;
      clearIdleTimer();
      if (!truncated) raw += decoder.end();
      resolve({ raw, truncated });
    };
    const finishIncomplete = () => {
      if (settled) return;
      truncated = true;
      finish();
    };
    function onIdleTimeout() {
      idleTimer = null;
      if (settled) return;
      stream.removeListener('data', onData);
      if (typeof stream.pause === 'function') stream.pause();
      if (!truncated) {
        const pending = raw + decoder.end();
        if (isCompleteJsonObject(pending)) {
          raw = pending;
          settled = true;
          resolve({ raw, truncated: false });
          return;
        }
        raw = pending;
      }
      writeDiagnostic(
        `[Hook] stdin stayed open without EOF for ${idleTimeoutMs} ms; treating the hook input as incomplete\n`,
      );
      finishIncomplete();
    }
    stream.on('data', onData);
    stream.once('end', finish);
    stream.once('error', finishIncomplete);
    stream.once('close', finishIncomplete);
    armIdleTimer();
  });
}
function getToolResult(
  input: { tool_response?: unknown; tool_output?: unknown } | null,
) {
  return input?.tool_response ?? input?.tool_output;
}
function getToolResultText(input: any) {
  const result = getToolResult(input);
  if (typeof result === 'string') return result;
  if (!result || typeof result !== 'object') return '';
  if ('output' in result && typeof result.output === 'string')
    return result.output;
  return [
    'stdout' in result ? result.stdout : undefined,
    'stderr' in result ? result.stderr : undefined,
  ]
    .filter((part) => typeof part === 'string' && part !== '')
    .join('\n');
}
function truncatedRootHookEvent(raw: string) {
  if (typeof raw !== 'string') return null;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = 0; index < raw.length; index += 1) {
    const character = raw[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quoted = false;
      continue;
    }
    if (character === '{' || character === '[') {
      depth += 1;
      continue;
    }
    if (character === '}' || character === ']') {
      depth -= 1;
      continue;
    }
    if (character !== '"') continue;
    if (depth === 1) {
      const match = raw
        .slice(index)
        .match(/^"hook_event_name"\s*:\s*"([A-Za-z]+)"/);
      if (match) return match[1];
    }
    quoted = true;
  }
  return null;
}
function getHookEventName(
  input: { hook_event_name?: unknown } | null,
  raw = '',
  env = process.env,
) {
  const fallback =
    typeof env.CLAUDE_HOOK_EVENT_NAME === 'string'
      ? env.CLAUDE_HOOK_EVENT_NAME
      : '';
  if (input && typeof input === 'object' && !Array.isArray(input)) {
    return typeof input.hook_event_name === 'string' && input.hook_event_name
      ? input.hook_event_name
      : fallback;
  }
  return truncatedRootHookEvent(raw) || fallback;
}
function writeHookResult(
  raw: string | undefined,
  result: HandlerResult | void,
) {
  const event = getHookEventName(null, raw);
  const status =
    typeof result?.exitCode === 'number' && Number.isInteger(result.exitCode)
      ? result.exitCode
      : 0;
  const stderr = String(result?.stderr || '');
  if (stderr)
    process.stderr.write(stderr.endsWith('\n') ? stderr : stderr + '\n');
  process.exitCode = status;
  if (status !== 0) return;
  const stdout =
    typeof result === 'string' ? result : (result?.stdout ?? result?.output);
  const { normalizeAdditionalContext } =
    require('../core/protocol/build-pre-tool-feedback.ts') as typeof import('../core/protocol/build-pre-tool-feedback.ts');
  const warnings = stderr
    .split('\n')
    .filter(
      (line) =>
        !line.startsWith('[governance]') &&
        /\b(?:WARNING|WARN|ERROR)\b|\[QualityGate\]|\[DesignQuality\]|\[StrategicCompact\]|\[Hook\] Remove console\.log/i.test(
          line,
        ),
    );
  const context = normalizeAdditionalContext(result?.additionalContext);
  let out: HookWireOutput = {};
  if (stdout && stdout !== raw) {
    try {
      out = JSON.parse(stdout);
    } catch {
      if (event === 'SessionStart')
        out = {
          hookSpecificOutput: {
            hookEventName: event,
            additionalContext: stdout,
          },
        };
      else return;
    }
  }
  if (event === 'PreToolUse' || event === 'PostToolUse') {
    const parts = [
      ...new Set(
        [
          out.hookSpecificOutput?.additionalContext,
          context,
          ...warnings,
        ].filter(Boolean),
      ),
    ];
    if (parts.length)
      out.hookSpecificOutput = {
        ...out.hookSpecificOutput,
        hookEventName: event,
        additionalContext: parts.join('\n'),
      };
  } else if (warnings.length) {
    out.systemMessage = [
      ...new Set([out.systemMessage, ...warnings].filter(Boolean)),
    ].join('\n');
  }
  if (Object.keys(out).length) process.stdout.write(JSON.stringify(out));
}
async function runHandlerCli(run: any, { blockTruncated = false } = {}) {
  try {
    const maxStdin = resolveMaxStdin(process.env.CLAUDE_HOOK_INPUT_MAX_BYTES);
    const { raw, truncated } = await readStdinRaw(process.stdin, { maxStdin });
    if (truncated) {
      if (blockTruncated) {
        process.stderr.write('Hook cannot inspect incomplete input\n');
        process.exitCode = 2;
      }
      return;
    }
    writeHookResult(raw, await run(raw));
  } catch (error) {
    process.stderr.write(
      '[Hook] ' +
        (error instanceof Error ? error.message : String(error)) +
        '\n',
    );
    process.exitCode = blockTruncated ? 2 : 1;
  }
}
export {
  runHandlerCli,
  writeHookResult,
  DEFAULT_MAX_STDIN,
  DEFAULT_STDIN_IDLE_TIMEOUT_MS,
  getHookEventName,
  getToolResult,
  getToolResultText,
  readStdinRaw,
  resolveMaxStdin,
  resolveStdinIdleTimeout,
};
