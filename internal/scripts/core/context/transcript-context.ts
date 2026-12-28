import {
  readFileTail,
  DEFAULT_TRANSCRIPT_TAIL_BYTES,
} from '../../infrastructure/file-tail.ts';
const STANDARD_CONTEXT_WINDOW_TOKENS = 200000;
const LARGE_CONTEXT_WINDOW_TOKENS = 1000000;
const DEFAULT_CONTEXT_THRESHOLD_STANDARD = 160000;
const DEFAULT_CONTEXT_THRESHOLD_LARGE = 250000;
const DEFAULT_CONTEXT_INTERVAL_TOKENS = 60000;
const MAX_TOKEN_SETTING = 10000000;
const LARGE_WINDOW_MODEL_MARKER = '[1m]';
const KNOWN_MODEL_WINDOW_TOKENS: [string, number][] = [
  ['claude-opus-5', LARGE_CONTEXT_WINDOW_TOKENS],
  ['claude-fable-5', LARGE_CONTEXT_WINDOW_TOKENS],
  ['claude-mythos-5', LARGE_CONTEXT_WINDOW_TOKENS],
];
function isKnownModelFamilyMatch(model: string, familyId: string) {
  const start = model.indexOf(familyId);
  if (start === -1) {
    return false;
  }
  const rest = model.slice(start + familyId.length);
  return !/^[A-Za-z0-9]/.test(rest) && !/^-[A-Za-z]/.test(rest);
}
function extractUsageTokens(record: { message: { usage: any } }) {
  const usage = record && record.message && record.message.usage;
  if (!usage || typeof usage !== 'object') {
    return 0;
  }
  const total =
    (Number.isFinite(usage.input_tokens) ? usage.input_tokens : 0) +
    (Number.isFinite(usage.cache_read_input_tokens)
      ? usage.cache_read_input_tokens
      : 0) +
    (Number.isFinite(usage.cache_creation_input_tokens)
      ? usage.cache_creation_input_tokens
      : 0);
  return total > 0 ? total : 0;
}
function readLatestContextTokens(
  transcriptPath: string,
  options: {
    tailBytes?: number;
    ignoreSidechain?: boolean;
    includePreviousUsage?: boolean;
  } = {},
) {
  if (typeof transcriptPath !== 'string' || !transcriptPath) {
    return null;
  }
  const tailBytes =
    Number.isInteger(options.tailBytes) && options.tailBytes! > 0
      ? options.tailBytes!
      : DEFAULT_TRANSCRIPT_TAIL_BYTES;
  const tail = readFileTail(transcriptPath, tailBytes + 1, {
    includeByteLength: true,
  });
  if (!tail) {
    return null;
  }
  const lines = tail.text.split('\n');
  const firstLine =
    tail.truncated || (tail.byteLength ?? 0) > tailBytes ? 1 : 0;
  let latest = null;
  for (let i = lines.length - 1; i >= firstLine; i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (options.ignoreSidechain && record && record.isSidechain === true)
      continue;
    const tokens = extractUsageTokens(record);
    if (tokens > 0) {
      const model =
        record.message && typeof record.message.model === 'string'
          ? record.message.model
          : '';
      if (!options.includePreviousUsage) return { tokens, model };
      if (!latest) latest = { tokens, model };
      else if (tokens !== latest.tokens)
        return { ...latest, previousTokens: tokens };
    }
  }
  return latest ? { ...latest, previousTokens: null } : null;
}
function resolveContextWindow(
  tokens: number,
  model: string,
  env: NodeJS.ProcessEnv = process.env,
) {
  const environment =
    env || (typeof process !== 'undefined' && process.env) || {};
  const explicitWindow = Number(environment.CLAUDE_CONTEXT_WINDOW_TOKENS || '');
  if (Number.isSafeInteger(explicitWindow) && explicitWindow > 0) {
    return { windowTokens: explicitWindow, inferred: false };
  }
  if (typeof model === 'string' && model.includes(LARGE_WINDOW_MODEL_MARKER)) {
    return { windowTokens: LARGE_CONTEXT_WINDOW_TOKENS, inferred: false };
  }
  if (typeof model === 'string') {
    const known = KNOWN_MODEL_WINDOW_TOKENS.find(([familyId]) =>
      isKnownModelFamilyMatch(model, familyId),
    );
    if (known) {
      return { windowTokens: known[1], inferred: false };
    }
  }
  if (Number.isFinite(tokens) && tokens > STANDARD_CONTEXT_WINDOW_TOKENS) {
    return { windowTokens: LARGE_CONTEXT_WINDOW_TOKENS, inferred: true };
  }
  const autoCompactWindow = Number(
    environment.CLAUDE_CODE_AUTO_COMPACT_WINDOW || '',
  );
  if (Number.isSafeInteger(autoCompactWindow) && autoCompactWindow > 0) {
    return { windowTokens: autoCompactWindow, inferred: false };
  }
  return { windowTokens: STANDARD_CONTEXT_WINDOW_TOKENS, inferred: true };
}
function resolveContextWindowTokens(tokens: number, model: any) {
  return resolveContextWindow(tokens, model).windowTokens;
}
function isContextWindowInferred(tokens: number, model: any) {
  return resolveContextWindow(tokens, model).inferred;
}
function resolveContextThreshold(env: NodeJS.ProcessEnv, windowTokens: number) {
  const raw = env && env.COMPACT_CONTEXT_THRESHOLD;
  if (raw !== undefined && raw !== null && raw !== '') {
    const parsed = Number.parseInt(raw!, 10);
    if (parsed === 0) {
      return 0;
    }
    if (Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TOKEN_SETTING) {
      return parsed;
    }
  }
  const defaultThreshold =
    windowTokens! >= LARGE_CONTEXT_WINDOW_TOKENS
      ? DEFAULT_CONTEXT_THRESHOLD_LARGE
      : DEFAULT_CONTEXT_THRESHOLD_STANDARD;
  const nativeBudget = Number(env && env.CLAUDE_CODE_AUTO_COMPACT_WINDOW);
  if (!Number.isSafeInteger(nativeBudget) || nativeBudget <= 0)
    return defaultThreshold;
  const nativeThreshold = Math.max(
    1,
    Math.floor(
      nativeBudget *
        (DEFAULT_CONTEXT_THRESHOLD_STANDARD / STANDARD_CONTEXT_WINDOW_TOKENS),
    ),
  );
  return Math.min(defaultThreshold, nativeThreshold);
}
function resolveContextInterval(env: NodeJS.ProcessEnv) {
  const raw = env && env.COMPACT_CONTEXT_INTERVAL;
  const parsed = Number.parseInt(raw!, 10);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= MAX_TOKEN_SETTING
    ? parsed
    : DEFAULT_CONTEXT_INTERVAL_TOKENS;
}
function computeContextBucket(
  tokens: number,
  threshold: number,
  interval: number,
) {
  if (!Number.isFinite(tokens) || threshold <= 0 || tokens < threshold) {
    return -1;
  }
  const step =
    Number.isInteger(interval) && interval > 0
      ? interval
      : DEFAULT_CONTEXT_INTERVAL_TOKENS;
  return Math.floor((tokens - threshold) / step);
}
function formatWindowLabel(windowTokens: number) {
  return windowTokens! >= LARGE_CONTEXT_WINDOW_TOKENS
    ? '1M'
    : `${Math.round(windowTokens! / 1000)}k`;
}
export {
  STANDARD_CONTEXT_WINDOW_TOKENS,
  LARGE_CONTEXT_WINDOW_TOKENS,
  DEFAULT_CONTEXT_THRESHOLD_STANDARD,
  DEFAULT_CONTEXT_THRESHOLD_LARGE,
  DEFAULT_CONTEXT_INTERVAL_TOKENS,
  DEFAULT_TRANSCRIPT_TAIL_BYTES,
  readFileTail,
  readLatestContextTokens,
  resolveContextWindow,
  resolveContextWindowTokens,
  isContextWindowInferred,
  resolveContextThreshold,
  resolveContextInterval,
  computeContextBucket,
  formatWindowLabel,
};
