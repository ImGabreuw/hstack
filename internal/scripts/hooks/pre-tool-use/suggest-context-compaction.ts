import fs from 'node:fs';
import path from 'node:path';
import {
  getTempDir,
  readStdinJson,
  log,
  output,
} from '../../infrastructure/utils.ts';
import {
  readLatestContextTokens,
  readFileTail,
  resolveContextWindow,
  resolveContextThreshold,
  resolveContextInterval,
  computeContextBucket,
  formatWindowLabel,
} from '../../core/context/transcript-context.ts';
import { buildPreToolUseAdditionalContext } from '../../core/protocol/build-pre-tool-feedback.ts';
const COUNTER_FILE_PREFIX = 'claude-tool-count-';
const CONTEXT_BUCKET_FILE_PREFIX = 'claude-context-bucket-';
const STATE_FILE_PREFIXES = [COUNTER_FILE_PREFIX, CONTEXT_BUCKET_FILE_PREFIX];
const DEFAULT_COMPACT_STATE_TTL_DAYS = 14;
function getCounterRetentionDays() {
  const raw = process.env.COMPACT_STATE_TTL_DAYS;
  if (!raw) return DEFAULT_COMPACT_STATE_TTL_DAYS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_COMPACT_STATE_TTL_DAYS;
}
function cleanupOldCounters(
  tempDir: string,
  retentionDays: number,
  currentStateFiles: any[],
) {
  let entries;
  try {
    entries = fs.readdirSync(tempDir, { withFileTypes: true });
  } catch {
    log('[StrategicCompact] Skipping counter sweep; directory read failed');
    return;
  }
  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  const currentBasenames = new Set(
    currentStateFiles.map((filePath: string) => path.basename(filePath)),
  );
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!STATE_FILE_PREFIXES.some((prefix) => entry.name.startsWith(prefix)))
      continue;
    if (currentBasenames.has(entry.name)) continue;
    const fullPath = path.join(tempDir, entry.name);
    let stats;
    try {
      stats = fs.statSync(fullPath);
    } catch {
      continue;
    }
    if (stats.mtimeMs >= cutoffMs) continue;
    try {
      fs.rmSync(fullPath, { force: true });
    } catch {
      log('[StrategicCompact] Warning: failed to prune a stale counter');
    }
  }
}
function writeRegularState(
  filePath: string,
  value: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(
    filePath,
    fs.constants.O_WRONLY |
      fs.constants.O_CREAT |
      (fs.constants.O_NONBLOCK || 0),
    0o600,
  );
  try {
    if (!fs.fstatSync(fd).isFile())
      throw new Error('Non-regular reminder state');
    fs.ftruncateSync(fd, 0);
    fs.writeFileSync(fd, value);
  } finally {
    fs.closeSync(fd);
  }
}
function incrementToolCallCount(counterFile: string) {
  let count = 1;
  try {
    const fd = fs.openSync(
      counterFile,
      fs.constants.O_RDWR |
        fs.constants.O_CREAT |
        fs.constants.O_APPEND |
        (fs.constants.O_NONBLOCK || 0),
      0o600,
    );
    try {
      if (!fs.fstatSync(fd).isFile()) return count;
      const buf = Buffer.alloc(64);
      const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
      if (bytesRead > 0) {
        const parsed = parseInt(buf.toString('utf8', 0, bytesRead).trim(), 10);
        count =
          Number.isFinite(parsed) && parsed > 0 && parsed <= 1000000
            ? parsed + 1
            : 1;
      }
      fs.ftruncateSync(fd, 0);
      fs.writeSync(fd, String(count), 0);
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    writeRegularState(counterFile, String(count));
  }
  return count;
}
function readContextBucketState(bucketFile: string) {
  const fallback = { bucket: -1, uncertainDrop: false, lastTokens: null };
  let lastTokens = null;
  try {
    const tail = readFileTail(`${bucketFile}.last-tokens`, 64);
    if (tail && !tail.truncated) {
      const parsed = parseInt(tail.text.trim(), 10);
      if (Number.isInteger(parsed) && parsed >= 0) lastTokens = parsed;
    }
  } catch {}
  try {
    const tail = readFileTail(bucketFile, 64);
    if (!tail || tail.truncated) return { ...fallback, lastTokens };
    const parsed = parseInt(tail.text.trim(), 10);
    if (!Number.isInteger(parsed)) return { ...fallback, lastTokens };
    if (parsed >= 0 && parsed <= 1000000)
      return { bucket: parsed, uncertainDrop: false, lastTokens };
    const encoded = -parsed - 2;
    const bucket = Math.floor(encoded / 1000000000);
    const lowTokens = encoded % 1000000000;
    return Number.isInteger(bucket) && bucket >= 0 && bucket <= 1000000
      ? { bucket, uncertainDrop: true, lowTokens, lastTokens }
      : { ...fallback, lastTokens };
  } catch {
    return { ...fallback, lastTokens };
  }
}
function uncertainDropState(bucket: number, lowTokens: number) {
  return String(-(bucket * 1000000000 + lowTokens + 2));
}
function buildContextSuggestion(
  transcriptPath: any,
  bucketFile: string,
  env: NodeJS.ProcessEnv,
) {
  try {
    const usage = readLatestContextTokens(transcriptPath, {
      ignoreSidechain: true,
      includePreviousUsage: true,
    });
    if (!usage) return null;
    const { windowTokens, inferred } = resolveContextWindow(
      usage.tokens,
      usage.model,
      env,
    );
    const threshold = resolveContextThreshold(env, windowTokens);
    if (threshold <= 0) return null;
    const interval = resolveContextInterval(env);
    const bucket = computeContextBucket(usage.tokens, threshold, interval);
    const state = readContextBucketState(bucketFile);
    const lastBucket = state.bucket;
    const missingPriorDrop =
      !Number.isFinite(
        (usage as typeof usage & { previousTokens?: number }).previousTokens,
      ) &&
      (state.lastTokens === null || usage.tokens < state.lastTokens);
    if (bucket < 0) {
      const observedDrop =
        Number.isFinite(
          (usage as typeof usage & { previousTokens?: number }).previousTokens,
        ) &&
        (usage as typeof usage & { previousTokens?: number }).previousTokens! >=
          threshold &&
        (usage as typeof usage & { previousTokens?: number }).previousTokens! >
          usage.tokens;
      if (lastBucket >= 0 && observedDrop) writeRegularState(bucketFile, '-1');
      else if (lastBucket >= 0 && missingPriorDrop) {
        writeRegularState(
          bucketFile,
          uncertainDropState(lastBucket, usage.tokens),
        );
      }
      return null;
    }
    if (lastBucket >= 0 && missingPriorDrop && bucket <= lastBucket) {
      writeRegularState(
        bucketFile,
        uncertainDropState(lastBucket, usage.tokens),
      );
    }
    const crossedThreshold =
      state.uncertainDrop &&
      usage.tokens > state.lowTokens! &&
      usage.tokens >= threshold;
    if (bucket <= lastBucket && !crossedThreshold) return null;
    writeRegularState(bucketFile, String(bucket));
    writeRegularState(`${bucketFile}.last-tokens`, String(usage.tokens));
    const approxTokens = `${Math.round(usage.tokens / 1000)}k`;
    const scale = inferred
      ? ''
      : ` (${Math.round((usage.tokens / windowTokens) * 100)}% of ${formatWindowLabel(windowTokens)} window)`;
    return `[StrategicCompact] Context ~${approxTokens} tokens${scale} - consider /compact at the next logical boundary`;
  } catch {
    log('[StrategicCompact] Context signal skipped: state update failed');
    return null;
  }
}
function buildCountSuggestion(
  count: number,
  threshold: number,
  transcriptPath: any,
) {
  const countWouldFire =
    count === threshold ||
    (count > threshold && (count - threshold) % 25 === 0);
  if (!countWouldFire) return null;
  if (count === threshold) {
    return `[StrategicCompact] ${threshold} tool calls reached - consider /compact if transitioning phases`;
  }
  return `[StrategicCompact] ${count} tool calls - good checkpoint for /compact if context is stale`;
}
function parseHookInput(inputOrRaw: string) {
  if (inputOrRaw && typeof inputOrRaw === 'object') return inputOrRaw;
  if (typeof inputOrRaw !== 'string' || !inputOrRaw.trim()) return {};
  try {
    return JSON.parse(inputOrRaw);
  } catch {
    return {};
  }
}
function runWithInput(inputOrRaw: any) {
  const input = parseHookInput(inputOrRaw);
  const rawSessionId =
    input && typeof input.session_id === 'string' && input.session_id
      ? input.session_id
      : process.env.CLAUDE_SESSION_ID || 'default';
  const sessionId = rawSessionId.replace(/[^a-zA-Z0-9_-]/g, '') || 'default';
  const transcriptPath =
    input && typeof input.transcript_path === 'string'
      ? input.transcript_path
      : '';
  const tempDir = getTempDir();
  const counterFile = path.join(tempDir, `${COUNTER_FILE_PREFIX}${sessionId}`);
  const bucketFile = path.join(
    tempDir,
    `${CONTEXT_BUCKET_FILE_PREFIX}${sessionId}`,
  );
  cleanupOldCounters(tempDir, getCounterRetentionDays(), [
    counterFile,
    bucketFile,
  ]);
  const rawThreshold = parseInt(process.env.COMPACT_THRESHOLD || '50', 10);
  const threshold =
    Number.isFinite(rawThreshold) && rawThreshold > 0 && rawThreshold <= 10000
      ? rawThreshold
      : 50;
  const count = incrementToolCallCount(counterFile);
  const messages = [];
  const contextSuggestion = buildContextSuggestion(
    transcriptPath,
    bucketFile,
    process.env,
  );
  if (contextSuggestion) {
    messages.push(contextSuggestion);
  }
  const countSuggestion = buildCountSuggestion(
    count,
    threshold,
    transcriptPath,
  );
  if (countSuggestion) {
    messages.push(countSuggestion);
  }
  if (messages.length === 0) return { exitCode: 0 };
  return {
    exitCode: 0,
    stderr: messages.join('\n'),
    additionalContext: messages,
  };
}
function run(inputOrRaw: {}) {
  try {
    return runWithInput(inputOrRaw);
  } catch {
    return {
      exitCode: 0,
      stderr:
        '[StrategicCompact] Error: Unable to update compaction reminder state',
    };
  }
}
async function main() {
  let input: any = {};
  try {
    input = await readStdinJson({ timeoutMs: 1000 });
  } catch {
    input = {};
  }
  const result: { additionalContext?: any } & { stderr?: any } = run(input);
  if (result.stderr) log(result.stderr);
  const stdout = buildPreToolUseAdditionalContext(result.additionalContext);
  if (stdout) output(stdout);
  process.exit(0);
}
if (import.meta.main) {
  main().catch(() => {
    console.error(
      '[StrategicCompact] Error: Unable to update compaction reminder state',
    );
    process.exit(0);
  });
}
export { run };
