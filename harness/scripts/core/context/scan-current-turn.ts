export interface TurnScan {
  turnId?: string | null;
  searches: {
    name: string;
    input: Record<string, any>;
    callsAgo: number;
    messageId?: string;
  }[];
  reads: { name: string; path: string; callsAgo: number }[];
  batchIds: Map<string, string>;
  resultIds: Set<string>;
  newestMessageId: string | null;
  shellCommands: string[];
}
export interface DeniedCall {
  call?: string;
  turn?: string | null;
  batch?: string;
  seen?: string | null;
  at?: number;
  inference_ended?: boolean;
}
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  readFileTail,
  DEFAULT_TRANSCRIPT_TAIL_BYTES,
} from '../../infrastructure/file-tail.ts';
const TRANSCRIPT_SCAN_MAX_LINES = 2000;
const SEARCH_TOOL_NAMES = new Set(['Glob', 'Grep', 'LS', 'Bash']);
const SHELL_TOOL_NAMES = new Set(['Bash']);
const TOOL_USE_ERROR_PREFIX = '<tool_use_error>';
function isObject(value: any) {
  return Boolean(value) && typeof value === 'object';
}
function neverThrows<Args extends unknown[], R, F>(
  fn: (...args: Args) => R,
  fallback: F,
): (...args: Args) => R | F {
  return (...args: Args) => {
    try {
      return fn(...args);
    } catch (_) {
      return fallback;
    }
  };
}
function transcriptPathFor(data: {
  transcript_path: any;
  transcriptPath: any;
}) {
  const candidate =
    (isObject(data) && (data.transcript_path || data.transcriptPath)) ||
    process.env.CLAUDE_TRANSCRIPT_PATH;
  return typeof candidate === 'string' ? candidate : '';
}
function pendingToolUseId(data: { tool_use_id: any }) {
  return isObject(data) && typeof data.tool_use_id === 'string'
    ? data.tool_use_id
    : '';
}
function recordContent(record: { message: any }) {
  const message = isObject(record) ? record.message : undefined;
  return isObject(message) ? message.content : undefined;
}
function isSkippedTranscriptRecord(record: {
  isSidechain: boolean;
  isMeta: boolean;
  type: string;
}) {
  return (
    !isObject(record) ||
    Array.isArray(record) ||
    record.isSidechain === true ||
    record.isMeta === true ||
    (record.type !== 'user' && record.type !== 'assistant')
  );
}
function isCompactionBoundary(record: {
  isSidechain: boolean;
  isCompactSummary: boolean;
  type: string;
  subtype: string;
}) {
  return (
    Boolean(record) &&
    typeof record === 'object' &&
    record.isSidechain !== true &&
    (record.isCompactSummary === true ||
      (record.type === 'system' && record.subtype === 'compact_boundary'))
  );
}
const MAX_PROMPT_ID_CHARS = 128;
function recordPromptId(record: { promptId: any }) {
  const id = isObject(record) ? record.promptId : undefined;
  return typeof id === 'string' && id && id.length <= MAX_PROMPT_ID_CHARS
    ? id
    : null;
}
function boundaryTurnId(
  record: { uuid: any },
  line: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  if (typeof record.uuid === 'string' && record.uuid) return record.uuid;
  return `h:${crypto.createHash('sha256').update(line).digest('hex').slice(0, 16)}`;
}
function isToolResultRecord(record: any) {
  const content = recordContent(record);
  return (
    Array.isArray(content) &&
    content.length > 0 &&
    content.every(
      (block) =>
        block && typeof block === 'object' && block.type === 'tool_result',
    )
  );
}
function toolResultText(content: any[]) {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const first = content.find(
    (block) => block && typeof block === 'object' && block.type === 'text',
  );
  return first && typeof first.text === 'string' ? first.text : '';
}
function isErrorToolResult(block: {
  is_error: string | boolean;
  content: any;
}) {
  if (!isObject(block)) return false;
  if (block.is_error === true || block.is_error === 'true') return true;
  return toolResultText(block.content)
    .trimStart()
    .startsWith(TOOL_USE_ERROR_PREFIX);
}
function scanCurrentTurn(transcriptPath: string, pendingId = '') {
  if (typeof transcriptPath !== 'string' || !transcriptPath) return null;
  let stat;
  try {
    stat = fs.statSync(transcriptPath);
  } catch (_) {
    return null;
  }
  if (!stat.isFile()) return null;
  const tail = readFileTail(transcriptPath, DEFAULT_TRANSCRIPT_TAIL_BYTES);
  if (!tail) return null;
  const lines = tail.text.split('\n');
  const firstLine = Math.max(
    tail.truncated ? 1 : 0,
    lines.length - TRANSCRIPT_SCAN_MAX_LINES,
  );
  const okResultIds = new Set();
  const resultIds = new Set();
  const toolUses: { block: any; messageId: any }[] = [];
  const batchIds = new Map();
  let newestMessageId: null = null;
  const windowPromptIds = new Set();
  const finish = (turnId: unknown) => ({
    turnId,
    searches: collectTurnSearches(toolUses, okResultIds, pendingId),
    batchIds,
    resultIds,
    newestMessageId,
    shellCommands: collectShellCommands(toolUses),
    reads: collectTurnReads(toolUses, pendingId),
  });
  for (let i = lines.length - 1; i >= firstLine; i--) {
    const line = lines[i]!.trim();
    if (!line) continue;
    let record;
    try {
      record = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (isCompactionBoundary(record))
      return finish(recordPromptId(record) || boundaryTurnId(record, line));
    if (
      isObject(record) &&
      record.type === 'user' &&
      record.isSidechain !== true
    ) {
      const id = recordPromptId(record);
      if (id) windowPromptIds.add(id);
    }
    if (isSkippedTranscriptRecord(record)) continue;
    if (record.type === 'user') {
      if (!isToolResultRecord(record))
        return finish(recordPromptId(record) || boundaryTurnId(record, line));
      for (const block of recordContent(record)) {
        if (typeof block.tool_use_id !== 'string') continue;
        resultIds.add(block.tool_use_id);
        if (!isErrorToolResult(block)) okResultIds.add(block.tool_use_id);
      }
      continue;
    }
    if (!isObject(record.message)) continue;
    const content = recordContent(record);
    const messageId =
      typeof record.message.id === 'string' && record.message.id
        ? record.message.id
        : null;
    if (newestMessageId === null && messageId) newestMessageId = messageId;
    if (!Array.isArray(content)) continue;
    for (let j = content.length - 1; j >= 0; j--) {
      const block = content[j];
      if (!block || typeof block !== 'object' || block.type !== 'tool_use')
        continue;
      toolUses.push({ block, messageId });
      if (messageId && typeof block.id === 'string')
        batchIds.set(block.id, messageId);
    }
  }
  if ((tail.truncated || firstLine > 0) && windowPromptIds.size <= 1) {
    return finish(windowPromptIds.size === 1 ? [...windowPromptIds][0] : null);
  }
  return {
    turnId: null,
    searches: [],
    batchIds: new Map(),
    resultIds: new Set(),
    newestMessageId: null,
    shellCommands: [],
    reads: [],
  };
}
function collectTurnSearches(
  toolUsesNewestFirst: any[],
  okResultIds: Set<unknown>,
  pendingId: string,
) {
  const idCounts = new Map();
  for (const { block } of toolUsesNewestFirst) {
    if (typeof block.id === 'string')
      idCounts.set(block.id, (idCounts.get(block.id) || 0) + 1);
  }
  const searches: { name: any; input: any; callsAgo: any; messageId: any }[] =
    [];
  const priorCalls = toolUsesNewestFirst.filter(
    ({ block }) => !pendingId || block.id !== pendingId,
  );
  priorCalls.forEach(({ block, messageId }: any, index: number) => {
    if (typeof block.id !== 'string' || !okResultIds.has(block.id)) return;
    if (idCounts.get(block.id) !== 1) return;
    if (!SEARCH_TOOL_NAMES.has(block.name)) return;
    if (!block.input || typeof block.input !== 'object') return;
    searches.push({
      name: block.name,
      input: block.input,
      callsAgo: index + 1,
      messageId,
    });
  });
  return searches;
}
function collectTurnReads(toolUsesNewestFirst: any[], pendingId: string) {
  const reads: { name: string; path: any; callsAgo: any }[] = [];
  toolUsesNewestFirst
    .filter(({ block }) => !pendingId || block.id !== pendingId)
    .forEach(({ block }: any, index: number) => {
      if (
        block.name !== 'Read' ||
        !isObject(block.input) ||
        typeof block.input.file_path !== 'string'
      )
        return;
      reads.push({
        name: 'Read',
        path: block.input.file_path,
        callsAgo: index + 1,
      });
    });
  return reads;
}
function collectShellCommands(toolUses: any[]) {
  return toolUses
    .filter(
      ({ block }) =>
        SHELL_TOOL_NAMES.has(block.name) &&
        block.input &&
        typeof block.input === 'object',
    )
    .map(({ block }) =>
      typeof block.input.command === 'string' ? block.input.command : '',
    );
}
function excludedBatchId(scan: TurnScan | null, data: any) {
  if (!isObject(scan)) return null;
  const pendingId = pendingToolUseId(data);
  const located =
    pendingId && scan!.batchIds instanceof Map
      ? scan!.batchIds.get(pendingId)
      : undefined;
  if (located) return located;
  if (pendingId) return null;
  return typeof scan!.newestMessageId === 'string'
    ? scan!.newestMessageId
    : null;
}
const UNWRITTEN_BATCH_MAX_MS = 10 * 60 * 1000;
function deniedCallFor(scan: TurnScan | null, data: any) {
  const call = pendingToolUseId(data);
  const turn = currentTurnId(scan);
  const batch =
    scan && scan.batchIds instanceof Map ? scan.batchIds.get(call) : null;
  if (!call || (!turn && !batch)) return null;
  return {
    call,
    turn,
    seen:
      typeof scan!.newestMessageId === 'string' ? scan!.newestMessageId : null,
    ...(batch ? { batch } : {}),
  };
}
function isSameBatchAsDenied(
  scan: TurnScan | null,
  data: any,
  denied: DeniedCall | null,
  now = Date.now(),
) {
  const pendingId = pendingToolUseId(data);
  if (
    !pendingId ||
    !isObject(denied) ||
    typeof denied!.call !== 'string' ||
    !denied!.call
  )
    return false;
  if (
    !isObject(scan) ||
    !(scan!.batchIds instanceof Map) ||
    !(scan!.resultIds instanceof Set)
  )
    return false;
  const deniedMessage = denied!.batch || scan!.batchIds.get(denied!.call);
  if (deniedMessage && scan!.batchIds.get(pendingId) === deniedMessage)
    return true;
  if (!denied!.turn || currentTurnId(scan) !== denied!.turn) return false;
  const answered = scan!.resultIds.has(denied!.call);
  if (!deniedMessage) {
    const age = now - denied!.at!;
    const unchanged =
      (scan!.newestMessageId || null) === (denied!.seen || null);
    return (
      denied!.inference_ended !== true &&
      !answered &&
      unchanged &&
      age >= 0 &&
      age <= UNWRITTEN_BATCH_MAX_MS
    );
  }
  const pendingMessage = scan!.batchIds.get(pendingId);
  if (pendingMessage) return pendingMessage === deniedMessage;
  const age = now - denied!.at!;
  return (
    denied!.inference_ended !== true &&
    !answered &&
    scan!.newestMessageId === deniedMessage &&
    age >= 0 &&
    age <= UNWRITTEN_BATCH_MAX_MS
  );
}
function createTurnScanner(data: any) {
  let scanned = false;
  let scan: {
    turnId: any;
    searches: any[];
    batchIds: Map<any, any>;
    resultIds: Set<unknown>;
    newestMessageId: any;
    shellCommands: any;
    reads: any[];
  } | null = null;
  return () => {
    if (!scanned) {
      scanned = true;
      try {
        scan = scanCurrentTurn(transcriptPathFor(data), pendingToolUseId(data));
      } catch (_) {
        scan = null;
      }
    }
    return scan;
  };
}
function targetNeedle(filePath: any) {
  const base = (String(filePath).split(/[\\/]/).pop() || '').toLowerCase();
  const ext = path.posix.extname(base);
  let stem = ext ? base.slice(0, -ext.length) : base;
  if (stem.endsWith('.test') || stem.endsWith('.spec'))
    stem = stem.slice(0, -5);
  if (stem.startsWith('test_')) stem = stem.slice(5);
  if (stem.endsWith('_test')) stem = stem.slice(0, -5);
  return stem;
}
function searchesMayNameTarget(scan: TurnScan | null, filePath: any) {
  if (!scan || !Array.isArray(scan.searches) || scan.searches.length === 0)
    return false;
  const needle = targetNeedle(filePath);
  if (!needle) return true;
  return scan.searches.some((search: { input: any }) => {
    const input = search && search.input;
    if (!isObject(input)) return false;
    let text = '';
    for (const value of Object.values(input)) {
      if (typeof value === 'string') text += `\n${value}`;
    }
    return text
      .toLowerCase()
      .replace(/["'\\]/g, '')
      .includes(needle);
  });
}
function currentTurnId(scan: Pick<TurnScan, 'turnId'> | null) {
  return scan && typeof scan.turnId === 'string' && scan.turnId
    ? scan.turnId
    : null;
}
const safeTranscriptPathFor = neverThrows(transcriptPathFor, '');
const safePendingToolUseId = neverThrows(pendingToolUseId, '');
const safeIsCompactionBoundary = neverThrows(isCompactionBoundary, false);
const safeIsToolResultRecord = neverThrows(isToolResultRecord, false);
const safeIsErrorToolResult = neverThrows(isErrorToolResult, false);
const safeScanCurrentTurn = neverThrows(scanCurrentTurn, null);
const safeExcludedBatchId = neverThrows(excludedBatchId, null);
const safeDeniedCallFor = neverThrows(deniedCallFor, null);
const safeIsSameBatchAsDenied = neverThrows(isSameBatchAsDenied, false);
const safeCreateTurnScanner = neverThrows(createTurnScanner, () => null);
const safeCurrentTurnId = neverThrows(currentTurnId, null);
const safeSearchesMayNameTarget = neverThrows(searchesMayNameTarget, true);
export {
  TRANSCRIPT_SCAN_MAX_LINES,
  UNWRITTEN_BATCH_MAX_MS,
  SEARCH_TOOL_NAMES,
  SHELL_TOOL_NAMES,
  safeTranscriptPathFor as transcriptPathFor,
  safePendingToolUseId as pendingToolUseId,
  safeIsCompactionBoundary as isCompactionBoundary,
  safeIsToolResultRecord as isToolResultRecord,
  safeIsErrorToolResult as isErrorToolResult,
  safeScanCurrentTurn as scanCurrentTurn,
  safeExcludedBatchId as excludedBatchId,
  safeDeniedCallFor as deniedCallFor,
  safeIsSameBatchAsDenied as isSameBatchAsDenied,
  safeCreateTurnScanner as createTurnScanner,
  safeCurrentTurnId as currentTurnId,
  safeSearchesMayNameTarget as searchesMayNameTarget,
};
