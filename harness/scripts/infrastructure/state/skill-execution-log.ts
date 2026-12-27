interface SkillLogOptions {
  homeDir?: string;
  lockTimeoutMs?: number;
  maxRecords?: number;
  now?: Date;
  runsFilePath?: string;
  stateStore?: {
    recordSkillExecution?: (record: any) => any;
    listSkillExecutionRecords?: () => any;
  };
}
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ensureDir, log } from '../utils.ts';
import { acquireFileLock } from '../file-lock.ts';
import type { URL } from 'node:url';
const VALID_OUTCOMES = new Set(['success', 'failure', 'partial']);
const VALID_FEEDBACK = new Set(['accepted', 'corrected', 'rejected']);
const MAX_RUN_RECORDS = 5000;
const RUNS_FILE_MODE = 0o600;
function resolveHomeDir(homeDir: string) {
  return homeDir ? path.resolve(homeDir) : os.homedir();
}
function getRunsFilePath(options: SkillLogOptions = {}) {
  if (options.runsFilePath) {
    return path.resolve(options.runsFilePath);
  }
  return path.join(
    process.env.CLAUDE_CONFIG_DIR
      ? (
          require('../claude-home.ts') as typeof import('../claude-home.ts')
        ).resolveClaudeHome()
      : path.join(resolveHomeDir(options.homeDir!), '.claude'),
    'state',
    'skill-runs.jsonl',
  );
}
function toNullableNumber(value: null, fieldName: string) {
  if (value === null || typeof value === 'undefined') {
    return null;
  }
  const numericValue = Number(value);
  if (!Number.isFinite(numericValue) || numericValue < 0) {
    throw new Error(
      `${fieldName} must be a number greater than or equal to zero`,
    );
  }
  return numericValue;
}
function normalizeExecutionRecord(
  input: {
    skill_id: any;
    skillId: any;
    skill_version: any;
    skillVersion: any;
    task_description: any;
    task_attempted: any;
    taskAttempted: any;
    outcome: any;
    recorded_at: any;
    user_feedback: any;
    userFeedback: any;
    failure_reason: any;
    failureReason: any;
    tokens_used: any;
    tokensUsed: any;
    duration_ms: any;
    durationMs: any;
  },
  options: SkillLogOptions = {},
) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('skill execution payload must be an object');
  }
  const skillId = input.skill_id || input.skillId;
  const skillVersion = input.skill_version || input.skillVersion;
  const taskDescription =
    input.task_description || input.task_attempted || input.taskAttempted;
  const outcome = input.outcome;
  const recordedAt =
    input.recorded_at || options.now || new Date().toISOString();
  const userFeedback = input.user_feedback || input.userFeedback || null;
  const failureReasons = [input.failure_reason, input.failureReason];
  if (typeof skillId !== 'string' || skillId.trim().length === 0) {
    throw new Error('skill_id is required');
  }
  if (typeof skillVersion !== 'string' || skillVersion.trim().length === 0) {
    throw new Error('skill_version is required');
  }
  if (
    typeof taskDescription !== 'string' ||
    taskDescription.trim().length === 0
  ) {
    throw new Error('task_description is required');
  }
  if (!VALID_OUTCOMES.has(outcome)) {
    throw new Error('outcome must be one of success, failure, or partial');
  }
  if (userFeedback !== null && !VALID_FEEDBACK.has(userFeedback)) {
    throw new Error(
      'user_feedback must be accepted, corrected, rejected, or null',
    );
  }
  if (
    failureReasons.some((value) => value != null && typeof value !== 'string')
  ) {
    throw new Error('failure_reason must be a string or null');
  }
  if (typeof recordedAt !== 'string' || Number.isNaN(Date.parse(recordedAt))) {
    throw new Error('recorded_at must be an ISO timestamp');
  }
  return {
    skill_id: skillId,
    skill_version: skillVersion,
    task_description: taskDescription,
    outcome,
    failure_reason: input.failure_reason || input.failureReason || null,
    tokens_used: toNullableNumber(
      input.tokens_used ?? input.tokensUsed,
      'tokens_used',
    ),
    duration_ms: toNullableNumber(
      input.duration_ms ?? input.durationMs,
      'duration_ms',
    ),
    user_feedback: userFeedback,
    recorded_at: recordedAt,
  };
}
function readJsonl(filePath: string) {
  if (!fs.existsSync(filePath)) {
    return [];
  }
  return fs
    .readFileSync(filePath, 'utf8')
    .split('\n')
    .map((line: string) => line.trim())
    .filter(Boolean)
    .reduce((rows: any, line: string) => {
      try {
        const record = JSON.parse(line);
        if (
          record &&
          typeof record === 'object' &&
          !Array.isArray(record) &&
          typeof record.skill_id === 'string' &&
          record.skill_id.trim().length > 0 &&
          VALID_OUTCOMES.has(record.outcome) &&
          typeof record.recorded_at === 'string' &&
          !Number.isNaN(Date.parse(record.recorded_at))
        ) {
          rows.push(record);
        }
      } catch {}
      return rows;
    }, []);
}
function appendRunRecord(
  runsFilePath: string,
  record: {
    skill_id: string;
    skill_version: string;
    task_description: string;
    outcome: any;
    failure_reason: any;
    tokens_used: number | null;
    duration_ms: number | null;
    user_feedback: any;
    recorded_at: string;
  },
  options: SkillLogOptions = {},
) {
  const maxRecords =
    Number.isInteger(options.maxRecords) && options.maxRecords! > 0
      ? options.maxRecords
      : MAX_RUN_RECORDS;
  ensureDir(path.dirname(runsFilePath));
  const release = acquireFileLock(runsFilePath, {
    label: 'skill run history',
    timeoutMs: options.lockTimeoutMs ?? 5000,
  });
  try {
    fs.appendFileSync(runsFilePath, `${JSON.stringify(record)}\n`, {
      encoding: 'utf8',
      mode: RUNS_FILE_MODE,
    });
    try {
      fs.chmodSync(runsFilePath, RUNS_FILE_MODE);
    } catch {}
    pruneRunRecords(runsFilePath, maxRecords!);
  } finally {
    try {
      release();
    } catch (error) {
      log(
        `[SkillTracker] Error releasing run history lock: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
function pruneRunRecords(
  runsFilePath: fs.PathOrFileDescriptor,
  maxRecords: number,
) {
  try {
    const lines = fs
      .readFileSync(runsFilePath, 'utf8')
      .split('\n')
      .filter(Boolean);
    if (lines.length <= maxRecords) {
      return;
    }
    fs.writeFileSync(runsFilePath, `${lines.slice(-maxRecords).join('\n')}\n`, {
      encoding: 'utf8',
      mode: RUNS_FILE_MODE,
    });
  } catch {}
}
function recordSkillExecution(
  input: {
    skill_id: string;
    skill_version: string;
    task_description: string;
    outcome: string;
  },
  options: SkillLogOptions = {},
) {
  const record = normalizeExecutionRecord(
    input as unknown as {
      skill_id: any;
      skillId: any;
      skill_version: any;
      skillVersion: any;
      task_description: any;
      task_attempted: any;
      taskAttempted: any;
      outcome: any;
      recorded_at: any;
      user_feedback: any;
      userFeedback: any;
      failure_reason: any;
      failureReason: any;
      tokens_used: any;
      tokensUsed: any;
      duration_ms: any;
      durationMs: any;
    },
    options,
  );
  if (
    options.stateStore &&
    typeof options.stateStore.recordSkillExecution === 'function'
  ) {
    try {
      const result = options.stateStore.recordSkillExecution(record);
      return {
        storage: 'state-store',
        record,
        result,
      };
    } catch {}
  }
  const runsFilePath = getRunsFilePath(options);
  appendRunRecord(runsFilePath, record, options);
  return {
    storage: 'jsonl',
    path: runsFilePath,
    record,
  };
}
function readSkillExecutionRecords(options: SkillLogOptions = {}) {
  if (
    options.stateStore &&
    typeof options.stateStore.listSkillExecutionRecords === 'function'
  ) {
    return options.stateStore.listSkillExecutionRecords();
  }
  return readJsonl(getRunsFilePath(options));
}
export {
  MAX_RUN_RECORDS,
  RUNS_FILE_MODE,
  VALID_FEEDBACK,
  VALID_OUTCOMES,
  getRunsFilePath,
  normalizeExecutionRecord,
  readSkillExecutionRecords,
  recordSkillExecution,
};
