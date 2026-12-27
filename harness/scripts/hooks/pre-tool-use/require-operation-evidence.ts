import type {
  TurnScan,
  DeniedCall,
} from '../../core/context/scan-current-turn.ts';
import type { EvidenceState } from '../../infrastructure/state/operation-evidence-state.ts';
import type { HandlerResult } from '../../infrastructure/hook-input.ts';
interface DecisionFields {
  target?: string;
  key?: string;
  cls?: string;
  sensitive?: boolean;
  questions?: string[];
  profile?: any;
  [key: string]: any;
}
interface GateContext {
  rawInput: string;
  data: Record<string, any>;
  toolInput: Record<string, any>;
  toolName: string;
  inSubagent?: boolean;
  getTurnScan?: () => TurnScan | null;
}
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { showRecoveryHints } from '../../core/policies/evidence/recovery-hints.ts';
import {
  extractCommandSubstitutions,
  extractSubshellGroups,
  extractBraceGroups,
} from '../../core/policies/shell/shell-substitution.ts';
import { stripHeredocBodies } from '../../core/policies/shell/strip-shell-heredocs.ts';
function lazily<T>(load: () => T): () => T {
  let loaded: T | undefined;
  return () => loaded || (loaded = load());
}
const targetClass = lazily(
  () =>
    require('../../core/policies/evidence/classify-operation-target.ts') as typeof import('../../core/policies/evidence/classify-operation-target.ts'),
);
const turnScan = lazily(
  () =>
    require('../../core/context/scan-current-turn.ts') as typeof import('../../core/context/scan-current-turn.ts'),
);
const changeProfile = lazily(
  () =>
    require('../../core/policies/evidence/classify-code-change.ts') as typeof import('../../core/policies/evidence/classify-code-change.ts'),
);
const metricsLib = lazily(
  () =>
    require('../../infrastructure/state/operation-evidence-metrics.ts') as typeof import('../../infrastructure/state/operation-evidence-metrics.ts'),
);
const readOnlyShell = lazily(() =>
  (
    require('../../core/policies/shell/detect-read-only-shell-command.ts') as typeof import('../../core/policies/shell/detect-read-only-shell-command.ts')
  ).createReadOnlyShell({
    quoteAwareSegments,
  }),
);
const searchEvidence = lazily(() =>
  (
    require('../../core/policies/evidence/match-search-evidence.ts') as typeof import('../../core/policies/evidence/match-search-evidence.ts')
  ).createSearchEvidence({
    quoteAwareSegments,
    commandBasename,
    SHELL_SEGMENT_SEPARATORS,
  }),
);
const questionIdsFor = (
  ...args: Parameters<ReturnType<typeof targetClass>['questionIdsFor']>
) => targetClass().questionIdsFor(...args);
const questionText = (
  ...args: Parameters<ReturnType<typeof targetClass>['questionText']>
) => targetClass().questionText(...args);
const condensedHintFor = (
  ...args: Parameters<ReturnType<typeof targetClass>['condensedHintFor']>
) => targetClass().condensedHintFor(...args);
const resolveTargetPath = (
  ...args: Parameters<ReturnType<typeof targetClass>['resolveTargetPath']>
) => targetClass().resolveTargetPath(...args);
const canonicalPathKey = (
  ...args: Parameters<ReturnType<typeof targetClass>['canonicalPathKey']>
) => targetClass().canonicalPathKey(...args);
const classifyTargetFor = (
  ...args: Parameters<ReturnType<typeof targetClass>['classifyTargetFor']>
) => targetClass().classifyTargetFor(...args);
const collapseGateDir = (
  ...args: Parameters<ReturnType<typeof targetClass>['collapseGateDir']>
) => targetClass().collapseGateDir(...args);
const isSensitiveTargetFor = (
  ...args: Parameters<ReturnType<typeof targetClass>['isSensitiveTargetFor']>
) => targetClass().isSensitiveTargetFor(...args);
const isHardLinkedTargetFor = (
  ...args: Parameters<ReturnType<typeof targetClass>['isHardLinkedTargetFor']>
) => targetClass().isHardLinkedTargetFor(...args);
const createTurnScanner = (
  ...args: Parameters<ReturnType<typeof turnScan>['createTurnScanner']>
) => turnScan().createTurnScanner(...args);
const currentTurnId = (
  ...args: Parameters<ReturnType<typeof turnScan>['currentTurnId']>
) => turnScan().currentTurnId(...args);
const transcriptPathFor = (
  ...args: Parameters<ReturnType<typeof turnScan>['transcriptPathFor']>
) => turnScan().transcriptPathFor(...args);
const profileChange = (
  ...args: Parameters<ReturnType<typeof changeProfile>['profileChange']>
) => changeProfile().profileChange(...args);
const appendMetrics = (
  ...args: Parameters<ReturnType<typeof metricsLib>['appendMetrics']>
) => metricsLib().appendMetrics(...args);
const metricsEvent = (
  ...args: Parameters<ReturnType<typeof metricsLib>['metricsEvent']>
) => metricsLib().metricsEvent(...args);
const isReadOnlyShellCommand = (
  ...args: Parameters<
    ReturnType<typeof readOnlyShell>['isReadOnlyShellCommand']
  >
) => readOnlyShell().isReadOnlyShellCommand(...args);
const hasEntries = (list: any[]) => Array.isArray(list) && list.length > 0;
const findCreditingSearch = (
  scan: { searches: any },
  filePath: any,
  allowDirMatch: boolean,
  data: Record<string, any> | undefined,
) =>
  scan &&
  hasEntries(scan.searches) &&
  (allowDirMatch ||
    turnScan().searchesMayNameTarget(
      scan as unknown as TurnScan | null,
      filePath,
    ))
    ? searchEvidence().findCreditingSearch(scan, filePath, allowDirMatch, data)
    : null;
const findClosestMiss = (
  scan: { reads: any; searches: any },
  filePath: any,
  allowDirMatch: boolean,
  data: Record<string, any> | undefined,
) =>
  scan &&
  (hasEntries(scan.reads) ||
    (hasEntries(scan.searches) &&
      (allowDirMatch ||
        turnScan().searchesMayNameTarget(
          scan as unknown as TurnScan | null,
          filePath,
        ))))
    ? searchEvidence().findClosestMiss(scan, filePath, allowDirMatch, data)
    : null;
import {
  getDenialCount,
  getCreditedCount,
  getCapAllowCount,
  getTrivialAllowCount,
  getRoutineReadonlyPassCount,
  getSiblingAllowCount,
  getClassCounts,
  mergeClassCounts,
  incrementClassCount,
  withEntry,
  dirGateKey,
  getDirGates,
  mergeDirGates,
  capDirGates,
  isDeniedCall,
  getBatchLocks,
  mergeBatchLocks,
  capBatchLocks,
} from '../../infrastructure/state/operation-evidence-state.ts';
const STATE_DIR =
  process.env.OPERATION_EVIDENCE_STATE_DIR ||
  path.join(
    process.env.HOME || process.env.USERPROFILE || '/tmp',
    '.operation-evidence',
  );
let activeStateFile: string | null = null;
let activeSessionKey = '';
const SESSION_TIMEOUT_MS = 30 * 60 * 1000;
const SESSION_ID_TIMEOUT_MS = 8 * 60 * 60 * 1000;
const PROJECT_KEY_PREFIX = 'proj-';
let activeIdleWindowMs = SESSION_TIMEOUT_MS;
const READ_HEARTBEAT_MS = 60 * 1000;
const MAX_CHECKED_ENTRIES = 500;
const MAX_SESSION_KEYS = 50;
const ROUTINE_BASH_SESSION_KEY = '__bash_session__';
const EDIT_WRITE_HOOK_ID = 'pre:edit-write:require-operation-evidence';
const BASH_HOOK_ID = 'pre:bash:require-operation-evidence';
const EDIT_WRITE_NARROW_RECOVERY_HINT =
  'Narrow recovery: add a matching path glob to `OPERATION_EVIDENCE_EXEMPT_GLOBS` to skip first-touch Edit/Write checks without disabling destructive Bash checks.';
const ROUTINE_BASH_NARROW_RECOVERY_HINT =
  'Narrow recovery: set `OPERATION_EVIDENCE_BASH_ROUTINE_DISABLED=1`; destructive Bash checks remain active.';
const CLAUDE_DISABLE_VALUES = new Set([
  '0',
  'false',
  'off',
  'disabled',
  'disable',
]);
const CLAUDE_ENABLE_VALUES = new Set([
  '1',
  'true',
  'on',
  'enabled',
  'enable',
  'yes',
]);
const DESTRUCTIVE_SQL =
  /\b(drop\s+(?:table|database|schema)|delete\s+from|truncate|alter\s+table\b[^;]*?\bdrop\s+column)\b/i;
let extraDestructiveCacheKey: string | null = null;
let extraDestructiveCacheRegex: RegExp | null = null;
let extraDestructiveWarnLogged = false;
function getExtraDestructiveRegex() {
  const raw = process.env.OPERATION_EVIDENCE_BASH_EXTRA_DESTRUCTIVE || '';
  if (!raw) {
    extraDestructiveCacheKey = '';
    extraDestructiveCacheRegex = null;
    return null;
  }
  if (raw === extraDestructiveCacheKey) {
    return extraDestructiveCacheRegex;
  }
  extraDestructiveCacheKey = raw;
  extraDestructiveWarnLogged = false;
  try {
    extraDestructiveCacheRegex = new RegExp(raw, 'i');
  } catch (err) {
    extraDestructiveCacheRegex = null;
    if (!extraDestructiveWarnLogged) {
      try {
        process.stderr.write(
          `[require-operation-evidence] ignoring invalid OPERATION_EVIDENCE_BASH_EXTRA_DESTRUCTIVE regex: ${err instanceof Error ? err.message : String(err)}\n`,
        );
      } catch (_) {}
      extraDestructiveWarnLogged = true;
    }
  }
  return extraDestructiveCacheRegex;
}
let exemptCacheKey: string | null = null;
let exemptCacheRegexes:
  | ({ written: string; regex: RegExp; absolute: boolean } | null)[]
  | null = null;
function exemptGlobRegex(glob: string) {
  let source = '';
  for (let index = 0; index < glob.length; index++) {
    const char = glob[index];
    if (char === '*' && glob[index + 1] === '*') {
      index++;
      if (glob[index + 1] === '/') {
        source += '(?:.*/)?';
        index++;
      } else source += '.*';
    } else if (char === '*') source += '[^/]*';
    else if (char === '?') source += '[^/]';
    else source += char!.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  try {
    return new RegExp(`^${source}$`);
  } catch (_) {
    return null;
  }
}
function getExemptMatchers() {
  const raw = process.env.OPERATION_EVIDENCE_EXEMPT_GLOBS || '';
  if (raw === exemptCacheKey) {
    return exemptCacheRegexes;
  }
  exemptCacheKey = raw;
  exemptCacheRegexes = raw
    .split(',')
    .map((s: any) => s.trim().replace(/\\/g, '/'))
    .filter(Boolean)
    .map((written: any) => {
      const glob = normalizeForMatch(written);
      const regex = exemptGlobRegex(glob);
      return regex
        ? {
            written,
            regex,
            absolute:
              path.posix.isAbsolute(glob) || path.win32.isAbsolute(glob),
          }
        : null;
    })
    .filter(Boolean);
  return exemptCacheRegexes;
}
function matchesExemptGlob(
  target: string,
  projectRoot: string,
  paths: typeof path,
  absoluteRegexFor = (matcher: { regex: any }) => matcher.regex,
) {
  const relative = paths.relative(projectRoot, target);
  const contained =
    relative !== '..' &&
    !relative.startsWith(`..${paths.sep}`) &&
    !paths.isAbsolute(relative);
  return getExemptMatchers()!.some(((matcher: {
    absolute: any;
    regex: { test: (arg0: string) => any };
  }) => {
    if (!matcher.absolute)
      return contained && matcher.regex.test(normalizeForMatch(relative));
    const regex = absoluteRegexFor(matcher);
    return Boolean(regex) && regex.test(normalizeForMatch(target));
  }) as unknown as (
    value: { written: string; regex: RegExp; absolute: boolean } | null,
    index: number,
    array: ({ written: string; regex: RegExp; absolute: boolean } | null)[],
  ) => unknown);
}
function realAbsoluteGlobRegex(glob: string, isWin: any) {
  const segments = glob.split('/');
  const wild = segments.findIndex((segment: string) => /[*?]/.test(segment));
  const literal = wild === -1 ? segments.length - 1 : wild;
  const prefix = segments.slice(0, literal).join('/') || '/';
  const realPrefix = targetClass().realLocationOf(
    isWin ? prefix.replace(/\//g, '\\') : prefix,
    isWin,
  );
  if (!realPrefix) return null;
  const rest = segments.slice(literal).join('/');
  return exemptGlobRegex(
    normalizeForMatch(`${realPrefix.replace(/[\\/]$/, '')}/${rest}`),
  );
}
function isExemptPath(filePath: string, data: Record<string, any> | undefined) {
  const projectRoot =
    process.env.CLAUDE_PROJECT_DIR || data!.cwd || process.cwd();
  if (typeof projectRoot !== 'string' || typeof filePath !== 'string')
    return false;
  const isWin = targetClass().WINDOWS_PATH_PATTERN.test(projectRoot);
  const paths = isWin ? path.win32 : path.posix;
  if (!paths.isAbsolute(projectRoot)) return false;
  const target = paths.resolve(projectRoot, filePath);
  if (!matchesExemptGlob(target, projectRoot, paths)) return false;
  if (isWin !== (process.platform === 'win32')) return true;
  const realTarget = targetClass().realLocationOf(target, isWin);
  if (!realTarget) return false;
  if (realTarget === target) return true;
  const realRoot =
    targetClass().realLocationOf(projectRoot, isWin) || projectRoot;
  return matchesExemptGlob(
    realTarget,
    realRoot,
    paths,
    (matcher: { written?: any } & { regex?: any }) =>
      matcher.regex.test(normalizeForMatch(realTarget))
        ? matcher.regex
        : realAbsoluteGlobRegex(matcher.written, isWin),
  );
}
function isRoutineBashGateDisabled() {
  return CLAUDE_ENABLE_VALUES.has(
    normalizeEnvValue(process.env.OPERATION_EVIDENCE_BASH_ROUTINE_DISABLED),
  );
}
function stripQuotedStrings(input: string) {
  return input
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""');
}
function explodeSubshells(input: any) {
  let out = input;
  for (let i = 0; i < 4; i += 1) {
    const before = out;
    out = out.replace(/\$\(([^()`]*)\)/g, ';$1;');
    out = out.replace(/`([^`]*)`/g, ';$1;');
    if (out === before) break;
  }
  return out;
}
function splitCommandSegments(input: string) {
  const stripped = explodeSubshells(stripQuotedStrings(input));
  return stripped
    .split(/[;|&]+/)
    .map((segment: string) => segment.replace(/(^|\s)#.*/, '$1').trim())
    .filter(Boolean);
}
function tokenize(segment: string) {
  return segment.split(/\s+/).filter(Boolean);
}
function tokenizeAllowlistedShellWords(input: string) {
  const tokens = [];
  let current = '';
  let quote = null;
  let escaped = false;
  for (const char of String(input || '')) {
    if (escaped) {
      current += char;
      escaped = false;
      continue;
    }
    if (char === '\\') {
      escaped = true;
      continue;
    }
    if (quote) {
      if (char === quote) {
        quote = null;
      } else {
        current += char;
      }
      continue;
    }
    if (char === '"' || char === "'") {
      quote = char;
      continue;
    }
    if (/\s/.test(char)) {
      if (current) {
        tokens.push(current);
        current = '';
      }
      continue;
    }
    current += char;
  }
  if (escaped) current += '\\';
  if (quote) return null;
  if (current) tokens.push(current);
  return tokens;
}
const SHELL_SEGMENT_SEPARATORS = new Set([';', '|', '&', '\n', '\r']);
const SHELL_TIME_TOKENS = new WeakMap();
function quoteAwareSegments(input: any) {
  const segments: any[][] = [];
  let words: WeakKey = [];
  let timeTokens = new Set();
  let current = '';
  let hasWord = false;
  let literalWord = true;
  let quote = null;
  let escaped = false;
  const flushWord = () => {
    if (hasWord) {
      if (literalWord && ['time', '-p', '--'].includes(current))
        timeTokens.add((words as { length: unknown }).length);
      (words as { push: any }).push(current);
    }
    current = '';
    hasWord = false;
    literalWord = true;
  };
  const flushSegment = () => {
    flushWord();
    if ((words as { length: any }).length) {
      if (timeTokens.size) SHELL_TIME_TOKENS.set(words, timeTokens);
      segments.push(words as unknown as any[]);
    }
    words = [];
    timeTokens = new Set();
  };
  const source = String(input || '');
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (escaped) {
      current += ch;
      hasWord = true;
      escaped = false;
      continue;
    }
    if (ch === '\\' && quote !== "'") {
      const next = source[i + 1];
      if (
        quote === '"' &&
        next &&
        !['$', '`', '"', '\\', '\n'].includes(next)
      ) {
        current += ch;
        hasWord = true;
        continue;
      }
      if (next === '\n') {
        i += 1;
        continue;
      }
      literalWord = false;
      escaped = true;
      hasWord = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      hasWord = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      literalWord = false;
      hasWord = true;
      continue;
    }
    if (SHELL_SEGMENT_SEPARATORS.has(ch!)) {
      flushSegment();
      continue;
    }
    if (/\s/.test(ch!)) {
      flushWord();
      continue;
    }
    current += ch;
    hasWord = true;
  }
  flushSegment();
  return segments;
}
const SHELL_WRAPPERS = new Set(['sh', 'bash', 'zsh', 'dash', 'ksh']);
const SQL_CLIENT_COMMANDS = new Set([
  'psql',
  'postgres',
  'mysql',
  'mariadb',
  'sqlite3',
  'sqlite',
  'sqlcmd',
  'isql',
  'pgcli',
  'mycli',
  'duckdb',
  'bq',
]);
function stripSqlLiterals(input: any) {
  return String(input || '')
    .replace(/'(?:[^']|'')*'/g, "''")
    .replace(/"(?:[^"\\]|\\.)*"/g, '""')
    .replace(/(\$[A-Za-z_][A-Za-z0-9_]*\$|\$\$)[\s\S]*?\1/g, '$$$$');
}
const SUDO_VALUE_FLAGS = new Set([
  '-u',
  '--user',
  '-g',
  '--group',
  '-U',
  '--other-user',
  '-p',
  '--prompt',
  '-C',
  '--close-from',
  '-D',
  '--chdir',
  '-h',
  '--host',
  '-r',
  '--role',
  '-t',
  '--type',
  '-T',
  '--command-timeout',
  '-R',
  '--chroot',
  '-a',
  '--auth-type',
  '-c',
  '--login-class',
]);
const DOAS_VALUE_FLAGS = new Set(['-u', '-C', '-a']);
const SUDO_BOOLEAN_FLAGS = new Set(
  'ABbEeHiKklNnPSsVv'.split('').map((c) => `-${c}`),
);
const DOAS_BOOLEAN_FLAGS = new Set(['-L', '-n', '-s']);
const SUDO_NON_EXEC_FLAGS = new Set([
  '-l',
  '--list',
  '-v',
  '--validate',
  '-K',
  '--remove-timestamp',
  '-V',
  '--version',
  '-e',
  '--edit',
  '--help',
]);
const DOAS_NON_EXEC_FLAGS = new Set(['-L', '-C']);
function isNonExecPrivilegeOption(
  arg: string,
  valueFlags: Set<string>,
  nonExecFlags: Set<string>,
  booleanFlags: Set<string>,
) {
  if (arg.startsWith('--')) {
    const separator = arg.indexOf('=');
    return nonExecFlags.has(separator === -1 ? arg : arg.slice(0, separator));
  }
  for (let i = 1; i < arg.length; i += 1) {
    const name = `-${arg[i]}`;
    if (nonExecFlags.has(name)) return true;
    if (valueFlags.has(name) || !booleanFlags.has(name)) return false;
  }
  return false;
}
const SUDO_LONG_OPTIONS = [
  '--background',
  '--preserve-env',
  '--edit',
  '--set-home',
  '--login',
  '--remove-timestamp',
  '--list',
  '--preserve-groups',
  '--shell',
  '--other-user',
  '--validate',
  '--askpass',
  '--auth-type',
  '--bell',
  '--close-from',
  '--login-class',
  '--chdir',
  '--group',
  '--help',
  '--host',
  '--reset-timestamp',
  '--no-update',
  '--non-interactive',
  '--prompt',
  '--chroot',
  '--role',
  '--stdin',
  '--command-timeout',
  '--type',
  '--user',
  '--version',
];
function canonicalSudoLongOption(arg: string) {
  if (!arg.startsWith('--') || arg === '--') return arg;
  const separator = arg.indexOf('=');
  const name = separator === -1 ? arg : arg.slice(0, separator);
  if (SUDO_LONG_OPTIONS.includes(name)) return arg;
  const matches = SUDO_LONG_OPTIONS.filter((option) => option.startsWith(name));
  if (matches.length !== 1) return arg;
  return separator === -1 ? matches[0] : `${matches[0]}${arg.slice(separator)}`;
}
function isSudoEnvAssignment(arg: string) {
  return arg[0] !== '/' && arg[0] !== '=' && arg.includes('=');
}
const EXEC_VALUE_FLAGS = new Set(['-a']);
const ENV_VALUE_FLAGS = new Set([
  '-u',
  '--unset',
  '-C',
  '--chdir',
  '-a',
  '--argv0',
  '-S',
  '--split-string',
]);
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;
function splitEnvWords(source: string) {
  const words: string[] = [];
  let word = '';
  let hasWord = false;
  let quote = null;
  const flush = () => {
    if (hasWord) words.push(word);
    word = '';
    hasWord = false;
  };
  const escapes: Record<string, any> = {
    f: '\f',
    n: '\n',
    r: '\r',
    t: '\t',
    v: '\v',
  };
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    if (ch === '\\' && quote !== "'") {
      const next = source[++i];
      if (next === undefined) return null;
      if (next === 'c') {
        if (quote) return null;
        flush();
        return words;
      }
      if (next === '_') {
        if (quote) {
          word += ' ';
          hasWord = true;
        } else flush();
        continue;
      }
      if (Object.prototype.hasOwnProperty.call(escapes, next))
        word += escapes[next];
      else if (['#', '$', '"', "'", '\\'].includes(next)) word += next;
      else return null;
      hasWord = true;
      continue;
    }
    if (quote) {
      if (ch === quote) quote = null;
      else word += ch;
      hasWord = true;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasWord = true;
    } else if (ch === '#' && !hasWord) {
      break;
    } else if (/\s/.test(ch!)) {
      flush();
    } else {
      word += ch;
      hasWord = true;
    }
  }
  if (quote) return null;
  flush();
  return words;
}
function wrapperValueOption(arg: string, valueFlags: Set<string>) {
  if (arg.startsWith('--')) {
    const separator = arg.indexOf('=');
    const name = separator === -1 ? arg : arg.slice(0, separator);
    return valueFlags.has(name)
      ? { name, value: separator === -1 ? undefined : arg.slice(separator + 1) }
      : null;
  }
  if (!arg.startsWith('-')) return null;
  for (let i = 1; i < arg.length; i += 1) {
    const name = `-${arg[i]}`;
    if (valueFlags.has(name)) {
      return { name, value: i + 1 < arg.length ? arg.slice(i + 1) : undefined };
    }
  }
  return null;
}
const DD_LAUNCHER_OPTIONS: Record<string, any> = {
  xargs: {
    values: new Set([
      '-a',
      '--arg-file',
      '-d',
      '--delimiter',
      '-E',
      '-I',
      '-J',
      '-L',
      '-n',
      '--max-args',
      '-P',
      '--max-procs',
      '-s',
      '--max-chars',
      '--process-slot-var',
    ]),
    optional: new Set(['-e', '--eof', '-i', '--replace', '-l', '--max-lines']),
    flags: new Set([
      '-0',
      '--null',
      '-r',
      '--no-run-if-empty',
      '-t',
      '--verbose',
      '-p',
      '--interactive',
      '-x',
      '--exit',
      '-o',
      '--open-tty',
      '--show-limits',
    ]),
  },
  timeout: {
    values: new Set(['-k', '--kill-after', '-s', '--signal']),
    optional: new Set(),
    flags: new Set(['-v', '--verbose', '--foreground', '--preserve-status']),
  },
  nice: {
    values: new Set(['-n', '--adjustment']),
    optional: new Set(),
    flags: new Set(),
  },
  nohup: { values: new Set(), optional: new Set(), flags: new Set() },
  time: {
    values: new Set(['-f', '--format', '-o', '--output-file']),
    optional: new Set(),
    flags: new Set([
      '-p',
      '--portability',
      '-a',
      '--append',
      '-q',
      '--quiet',
      '-v',
      '--verbose',
    ]),
    nonCommand: new Set(['--help', '-V', '--version']),
  },
  stdbuf: {
    values: new Set(['-i', '--input', '-o', '--output', '-e', '--error']),
    optional: new Set(),
    flags: new Set(),
  },
  ionice: {
    values: new Set(['-c', '--class', '-n', '--classdata']),
    optional: new Set(),
    flags: new Set(['-t', '--ignore']),
    nonCommand: new Set(['-p', '--pid', '-P', '--pgid', '-u', '--uid']),
  },
  setsid: {
    values: new Set(),
    optional: new Set(),
    flags: new Set(['-c', '--ctty', '-f', '--fork', '-w', '--wait']),
  },
  taskset: {
    values: new Set(),
    optional: new Set(),
    flags: new Set(['-a', '--all-tasks', '-c', '--cpu-list']),
  },
};
function ddLauncherCommandIndex(argv: string[], index: number, name: string) {
  const options = DD_LAUNCHER_OPTIONS[name];
  const timeLongOptions =
    name === 'time'
      ? [...options.values, ...options.flags, ...options.nonCommand].filter(
          (flag) => flag.startsWith('--'),
        )
      : null;
  index += 1;
  while (index < argv.length) {
    const arg = argv[index];
    if (arg === '--') {
      index += 1;
      break;
    }
    if (!arg!.startsWith('-') || arg === '-') break;
    if (name === 'nice' && /^--?\d+$/.test(arg!)) {
      index += 1;
      continue;
    }
    const step = arg!.startsWith('--')
      ? ddLauncherLongOptionStep(arg!, options, timeLongOptions)
      : ddLauncherShortClusterStep(arg!, options);
    if (step === -1) return argv.length;
    index += step;
  }
  return name === 'timeout' || name === 'taskset' ? index + 1 : index;
}
function ddLauncherLongOptionStep(
  arg: string,
  options: { values: any; optional: any; flags: any; nonCommand: any },
  timeLongOptions: any[] | null,
) {
  const { values, optional, flags, nonCommand } = options;
  const separator = arg.indexOf('=');
  let flag = separator === -1 ? arg : arg.slice(0, separator);
  if (timeLongOptions && !timeLongOptions.includes(flag)) {
    const matches = timeLongOptions.filter((option: string) =>
      option.startsWith(flag),
    );
    if (matches.length !== 1) return -1;
    [flag] = matches;
  }
  if (nonCommand && nonCommand.has(flag)) return -1;
  if (values.has(flag)) return separator === -1 ? 2 : 1;
  if (optional.has(flag) || (separator === -1 && flags.has(flag))) return 1;
  return -1;
}
function ddLauncherShortClusterStep(
  arg: string,
  options: { values: any; optional: any; flags: any; nonCommand: any },
) {
  const { values, optional, flags, nonCommand } = options;
  for (let offset = 1; offset < arg.length; offset += 1) {
    const flag = `-${arg[offset]}`;
    if (nonCommand && nonCommand.has(flag)) return -1;
    if (values.has(flag)) return offset + 1 === arg.length ? 2 : 1;
    if (optional.has(flag)) return 1;
    if (!flags.has(flag)) return -1;
  }
  return 1;
}
function unwrapLeadWrappers(
  tokens: Record<string, any>,
  allowShellBuiltins = true,
  allowDdLaunchers = false,
) {
  let argv = tokens.slice();
  let index = 0;
  let allowAssignments = true;
  let allowShellTime = allowShellBuiltins;
  const timeTokens = SHELL_TIME_TOKENS.get(tokens);
  let budget = tokens.reduce(
    (size: any, token: string) => size + token.length + 1,
    1,
  );
  function isReservedTime() {
    return (
      allowDdLaunchers &&
      allowShellTime &&
      argv[index] === 'time' &&
      timeTokens &&
      timeTokens.has(index)
    );
  }
  function skipReservedTime() {
    index += 1;
    if (argv[index] === '-p' && timeTokens.has(index)) index += 1;
    if (argv[index] === '--' && timeTokens.has(index)) index += 1;
    return false;
  }
  function skipCommandBuiltin() {
    allowShellTime = false;
    index += 1;
    while (
      index < argv.length &&
      argv[index].startsWith('-') &&
      argv[index] !== '-'
    ) {
      const flag = argv[index++];
      if (flag === '--') break;
      if (!/^-[pVv]+$/.test(flag) || /[vV]/.test(flag)) return true;
    }
    allowAssignments = false;
    return false;
  }
  function skipExecBuiltin() {
    allowShellTime = false;
    index += 1;
    while (
      index < argv.length &&
      argv[index].startsWith('-') &&
      argv[index] !== '-'
    ) {
      const flag = argv[index];
      if (flag === '--') {
        index += 1;
        break;
      }
      const option = wrapperValueOption(flag, EXEC_VALUE_FLAGS);
      const flagLetters = option
        ? flag.slice(1, flag.indexOf('a'))
        : flag.slice(1);
      if (!/^[cl]*$/.test(flagLetters)) return true;
      index += option && option.value === undefined ? 2 : 1;
    }
    allowShellBuiltins = false;
    allowAssignments = false;
    return false;
  }
  function skipDdLauncher(base: any) {
    index = ddLauncherCommandIndex(argv, index, base);
    allowShellTime = false;
    allowShellBuiltins = false;
    allowAssignments = false;
    return false;
  }
  function skipPrivilegeWrapper(base: string) {
    allowShellTime = false;
    allowShellBuiltins = false;
    allowAssignments = true;
    const valueFlags = base === 'sudo' ? SUDO_VALUE_FLAGS : DOAS_VALUE_FLAGS;
    const nonExecFlags =
      base === 'sudo' ? SUDO_NON_EXEC_FLAGS : DOAS_NON_EXEC_FLAGS;
    const booleanFlags =
      base === 'sudo' ? SUDO_BOOLEAN_FLAGS : DOAS_BOOLEAN_FLAGS;
    index += 1;
    while (index < argv.length) {
      const flag =
        base === 'sudo' ? canonicalSudoLongOption(argv[index]) : argv[index];
      if (flag === '--') {
        index += 1;
        break;
      }
      if (base === 'sudo' && isSudoEnvAssignment(flag)) {
        index += 1;
        continue;
      }
      if (flag === '-' || !flag.startsWith('-')) break;
      if (
        isNonExecPrivilegeOption(flag, valueFlags, nonExecFlags, booleanFlags)
      )
        return true;
      const option = wrapperValueOption(flag, valueFlags);
      index += option && option.value === undefined ? 2 : 1;
    }
    return false;
  }
  function expandEnvSplit(option: { name?: any; value: any }) {
    const separate = option.value === undefined;
    const source = separate ? argv[index + 1] : option.value;
    if (source === undefined || budget-- <= 0) return true;
    const expanded = splitEnvWords(source);
    if (!expanded) return true;
    argv = [...expanded, ...argv.slice(index + (separate ? 2 : 1))];
    index = 0;
    return false;
  }
  function skipEnvWrapper() {
    allowShellTime = false;
    allowShellBuiltins = false;
    allowAssignments = true;
    index += 1;
    while (index < argv.length) {
      const arg = argv[index];
      if (arg === '--') {
        index += 1;
        break;
      }
      const option = wrapperValueOption(arg, ENV_VALUE_FLAGS);
      if (
        option &&
        (option.name === '-S' || option.name === '--split-string')
      ) {
        if (expandEnvSplit(option)) return true;
        continue;
      }
      if (option) {
        index += option.value === undefined ? 2 : 1;
        continue;
      }
      if (arg.startsWith('-') || SHELL_ASSIGNMENT.test(arg)) {
        index += 1;
        continue;
      }
      break;
    }
    return false;
  }
  function leadWrapperFor(base: string) {
    if (isReservedTime()) return skipReservedTime;
    if (allowShellBuiltins && base === 'command') return skipCommandBuiltin;
    if (allowShellBuiltins && base === 'exec') return skipExecBuiltin;
    if (
      allowDdLaunchers &&
      Object.prototype.hasOwnProperty.call(DD_LAUNCHER_OPTIONS, base)
    )
      return skipDdLauncher;
    if (base === 'sudo' || base === 'doas') return skipPrivilegeWrapper;
    if (base === 'env') return skipEnvWrapper;
    return null;
  }
  while (index < argv.length && budget-- > 0) {
    while (
      allowAssignments &&
      index < argv.length &&
      SHELL_ASSIGNMENT.test(argv[index])
    ) {
      index += 1;
      allowShellTime = false;
    }
    if (index >= argv.length) return [];
    const base = commandBasename(argv[index]);
    const wrapper = leadWrapperFor(base);
    if (!wrapper) return argv.slice(index);
    if (wrapper(base)) return [];
  }
  return [];
}
function suCommandLines(argv: string[]) {
  const commandLines = [];
  for (let i = 1; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg!.startsWith('--command=')) {
      commandLines.push(arg!.slice('--command='.length));
    } else if (
      (arg === '--command' || /^-[A-Za-z]*c$/.test(arg!)) &&
      i + 1 < argv.length
    ) {
      commandLines.push(argv[i + 1]);
      i += 1;
    }
  }
  return commandLines;
}
function isDestructiveSqlClient(tokens: any[]) {
  if (!tokens || tokens.length === 0) return false;
  const argv = unwrapLeadWrappers(tokens, true, true);
  if (!SQL_CLIENT_COMMANDS.has(commandBasename(argv[0]))) return false;
  return DESTRUCTIVE_SQL.test(stripSqlLiterals(argv.join(' ')));
}
function isDestructiveQuoteAware(raw: string, depth = 0) {
  if (depth > 4) return true;
  const executable = depth === 0 ? raw : stripHeredocBodies(raw);
  for (const body of collectExecutableBodies(executable)) {
    for (const tokens of quoteAwareSegments(body)) {
      if (tokens.length === 0) continue;
      if (isDestructiveRmOrGit(tokens)) return true;
      if (isDestructiveDd(tokens)) return true;
      if (isDestructiveSqlClient(tokens)) return true;
      if (isDestructiveFindExec(tokens)) return true;
      const argv = unwrapLeadWrappers(tokens, true, true);
      if (isDestructiveFindExec(argv)) return true;
      const execShells = findExecArgvs(argv).map((exec) =>
        unwrapLeadWrappers(exec, false, true),
      );
      for (const shellArgv of [argv, ...execShells]) {
        for (const commandLine of nestedShellCommandLines(shellArgv)) {
          if (isDestructiveQuoteAware(commandLine, depth + 1)) return true;
        }
      }
    }
  }
  return false;
}
function nestedShellCommandLines(argv: any[]) {
  const base = commandBasename(argv[0]);
  if (SHELL_WRAPPERS.has(base)) {
    const ci = argv.findIndex(
      (arg: string, i: number) => i > 0 && /^-[A-Za-z]*c[A-Za-z]*$/.test(arg),
    );
    return ci !== -1 && argv[ci + 1] ? [argv[ci + 1]] : [];
  }
  return base === 'su' ? suCommandLines(argv) : [];
}
function commandBasename(token: string | undefined) {
  if (!token) return '';
  return token
    .replace(/^.*[\\/]/, '')
    .replace(/\.exe$/i, '')
    .toLowerCase();
}
function isDestructiveDd(tokens: any, allowShellBuiltins = true) {
  const argv = unwrapLeadWrappers(tokens, allowShellBuiltins, true);
  return (
    commandBasename(argv[0]) === 'dd' &&
    argv.slice(1).some((operand: string) => /^(?:if|of)=/i.test(operand))
  );
}
function isDestructiveRmOrGit(tokens: any) {
  if (isDestructiveRm(tokens) || isDestructiveGit(tokens)) return true;
  const argv = unwrapLeadWrappers(tokens, true, true);
  return argv.length > 0 && (isDestructiveRm(argv) || isDestructiveGit(argv));
}
function isDestructiveRm(tokens: any[]) {
  if (tokens.length === 0 || commandBasename(tokens[0]) !== 'rm') return false;
  let hasR = false;
  let hasF = false;
  for (const t of tokens.slice(1)) {
    if (t === '--recursive') {
      hasR = true;
      continue;
    }
    if (t === '--force') {
      hasF = true;
      continue;
    }
    if (!t.startsWith('-') || t.startsWith('--')) continue;
    const body = t.slice(1);
    if (/[rR]/.test(body)) hasR = true;
    if (/f/.test(body)) hasF = true;
  }
  return hasR && hasF;
}
function findGitSubcommand(tokens: any[]) {
  if (tokens.length === 0 || commandBasename(tokens[0]) !== 'git') return null;
  const valueConsumingShort = new Set(['-c', '-C']);
  const valueConsumingLong = new Set([
    '--git-dir',
    '--work-tree',
    '--namespace',
    '--super-prefix',
  ]);
  let i = 1;
  while (i < tokens.length) {
    const t = tokens[i];
    if (valueConsumingShort.has(t) || valueConsumingLong.has(t)) {
      i += 2;
      continue;
    }
    if (
      t.startsWith('--git-dir=') ||
      t.startsWith('--work-tree=') ||
      t.startsWith('--namespace=') ||
      t.startsWith('--super-prefix=')
    ) {
      i += 1;
      continue;
    }
    if (t.startsWith('-')) {
      i += 1;
      continue;
    }
    return { command: t.toLowerCase(), rest: tokens.slice(i + 1) };
  }
  return null;
}
const SHARED_GIT_BRANCHES = new Set(['main', 'master', 'develop', 'trunk']);
function pushTargetsSharedBranch(rest: any[]) {
  const valueConsuming = new Set([
    '-o',
    '--push-option',
    '--receive-pack',
    '--exec',
  ]);
  const positional = [];
  let remoteViaFlag = false;
  for (let i = 0; i < rest.length; i++) {
    const t = rest[i];
    if (t === '--repo') {
      remoteViaFlag = true;
      i += 1;
      continue;
    }
    if (t.startsWith('--repo=')) {
      remoteViaFlag = true;
      continue;
    }
    if (valueConsuming.has(t)) {
      i += 1;
      continue;
    }
    if (t.startsWith('-')) continue;
    positional.push(t);
  }
  const refspecs = remoteViaFlag ? positional : positional.slice(1);
  for (const refspec of refspecs) {
    const cleaned = refspec.startsWith('+') ? refspec.slice(1) : refspec;
    const dst = cleaned.includes(':')
      ? cleaned.slice(cleaned.indexOf(':') + 1)
      : cleaned;
    const branch = dst.startsWith('refs/heads/')
      ? dst.slice('refs/heads/'.length)
      : dst;
    if (SHARED_GIT_BRANCHES.has(branch)) return true;
  }
  return false;
}
function hasShortFlag(token: string, letter: string) {
  return (
    token.startsWith('-') &&
    !token.startsWith('--') &&
    token.slice(1).includes(letter)
  );
}
function isDestructiveGitCheckout(rest: any[]) {
  return rest.some(
    (t: string) =>
      t === '--' || t === '.' || t === '--force' || hasShortFlag(t, 'f'),
  );
}
function isDestructiveGitSwitch(rest: any[]) {
  return rest.some(
    (t: string) =>
      t === '--discard-changes' ||
      t === '--force' ||
      (t.startsWith('-') && !t.startsWith('--') && /[fC]/.test(t.slice(1))),
  );
}
function isDestructiveGitPush(rest: any) {
  let withLease = false;
  let bareForce = false;
  let plusRefspecForce = false;
  for (const t of rest) {
    if (t === '--force-with-lease' || t.startsWith('--force-with-lease=')) {
      withLease = true;
      continue;
    }
    if (t === '--force' || t.startsWith('--force=') || hasShortFlag(t, 'f')) {
      bareForce = true;
      continue;
    }
    if (t.startsWith('+') && t.length > 1 && /^\+(?:[a-zA-Z_/.:]|HEAD)/.test(t))
      plusRefspecForce = true;
  }
  if (bareForce || (plusRefspecForce && !withLease)) return true;
  return withLease && pushTargetsSharedBranch(rest);
}
function isDestructiveGitBranch(rest: any) {
  let del = false;
  let force = false;
  for (const t of rest) {
    if (t === '--delete') {
      del = true;
      continue;
    }
    if (t === '--force') {
      force = true;
      continue;
    }
    if (!t.startsWith('-') || t.startsWith('--')) continue;
    const body = t.slice(1);
    if (body.includes('D')) return true;
    if (body.includes('d')) del = true;
    if (body.includes('f')) force = true;
  }
  return del && force;
}
function isDestructiveGitRestore(rest: any[]) {
  const has = (long: string, short: string) =>
    rest.some((t: any) => t === long || hasShortFlag(t, short));
  const staged = has('--staged', 'S');
  const worktree = has('--worktree', 'W');
  return worktree || !staged;
}
const DESTRUCTIVE_GIT_SUBCOMMANDS = new Map([
  ['reset', (rest: any[]) => rest.includes('--hard')],
  ['checkout', isDestructiveGitCheckout],
  [
    'clean',
    (rest: any[]) =>
      rest.some((t: string) => t === '--force' || hasShortFlag(t, 'f')),
  ],
  ['push', isDestructiveGitPush],
  ['commit', (rest: any[]) => rest.includes('--amend')],
  [
    'rm',
    (rest: any[]) =>
      rest.some(
        (t: string) =>
          t.startsWith('-') && !t.startsWith('--') && /[rR]/.test(t.slice(1)),
      ),
  ],
  ['switch', isDestructiveGitSwitch],
  ['branch', isDestructiveGitBranch],
  ['stash', (rest: string[]) => rest[0] === 'drop' || rest[0] === 'clear'],
  ['reflog', (rest: string[]) => rest[0] === 'expire' || rest[0] === 'delete'],
  [
    'update-ref',
    (rest: any[]) => rest.includes('-d') || rest.includes('--delete'),
  ],
  ['restore', isDestructiveGitRestore],
]);
function isDestructiveGit(tokens: any) {
  const sub = findGitSubcommand(tokens);
  if (!sub) return false;
  const check = DESTRUCTIVE_GIT_SUBCOMMANDS.get(sub.command);
  return check ? check(sub.rest) : false;
}
function collectExecutableBodies(raw: string) {
  const bodies = [raw];
  const queue = [raw];
  const seen = new Set();
  while (queue.length) {
    const current = queue.shift();
    if (seen.has(current)) continue;
    seen.add(current);
    for (const body of extractCommandSubstitutions(current)) {
      if (seen.has(body)) continue;
      bodies.push(body);
      queue.push(body);
    }
    for (const body of extractSubshellGroups(current!)) {
      if (seen.has(body)) continue;
      bodies.push(body);
      queue.push(body);
    }
    for (const body of extractBraceGroups(current!)) {
      if (seen.has(body)) continue;
      bodies.push(body);
      queue.push(body);
    }
  }
  return bodies;
}
const FIND_VALUE_PREDICATES = new Set([
  '-name',
  '-iname',
  '-path',
  '-ipath',
  '-wholename',
  '-iwholename',
  '-regex',
  '-iregex',
  '-type',
  '-xtype',
  '-maxdepth',
  '-mindepth',
  '-mtime',
  '-mmin',
  '-atime',
  '-amin',
  '-ctime',
  '-cmin',
  '-newer',
  '-anewer',
  '-cnewer',
  '-used',
  '-uid',
  '-gid',
  '-user',
  '-group',
  '-perm',
  '-size',
  '-inum',
  '-links',
  '-fstype',
  '-context',
  '-lname',
  '-ilname',
  '-printf',
  '-fprint',
  '-fprint0',
  '-fls',
  '-samefile',
  '-files0-from',
  '-regextype',
]);
const FIND_EXEC_ACTIONS = new Set(['-exec', '-execdir', '-ok', '-okdir']);
function isDestructiveFindExec(command: any) {
  const quoteAware = Array.isArray(command);
  const tokens = quoteAware ? command : tokenize(String(command || '').trim());
  return findExecArgvs(tokens).some((argv) =>
    isDestructiveFindExecArgv(argv, quoteAware),
  );
}
function findExecArgvs(tokens: any[]) {
  if (commandBasename(tokens[0]) !== 'find') return [];
  const actions = [];
  for (let index = 1; index < tokens.length; index += 1) {
    const action = tokens[index];
    if (action === '-fprintf') {
      index += 2;
      continue;
    }
    if (
      FIND_VALUE_PREDICATES.has(action) ||
      /^-newer[a-zA-Z]{2}$/.test(action)
    ) {
      index += 1;
      continue;
    }
    if (!FIND_EXEC_ACTIONS.has(action)) continue;
    const exec = readFindExecArgv(tokens, index + 1, action);
    index = exec.index;
    if (exec.argv.length) actions.push(exec.argv);
  }
  return actions;
}
function readFindExecArgv(tokens: any[], start: number, action: string) {
  const argv = [];
  let index = start;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (
      token === ';' ||
      token === '\\;' ||
      (token === '+' &&
        (action === '-exec' || action === '-execdir') &&
        argv[argv.length - 1] === '{}')
    )
      break;
    argv.push(token);
  }
  return { argv, index };
}
function isDestructiveFindExecArgv(argv: any[], quoteAware: boolean) {
  if (quoteAware && isDestructiveDd(argv, false)) return true;
  if (isDestructiveFindExecCommand(argv)) return true;
  if (!quoteAware) return false;
  const resolved = unwrapLeadWrappers(argv, false, true);
  return resolved.length > 0 && isDestructiveFindExecCommand(resolved);
}
function isDestructiveFindExecCommand(argv: any[]) {
  const baseCmd = commandBasename(argv[0]);
  if (baseCmd === 'rm' || baseCmd === 'rmdir' || baseCmd === 'unlink')
    return true;
  if (baseCmd !== 'git') return false;
  const sub = findGitSubcommand(argv);
  return Boolean(sub && sub.command === 'reset' && sub.rest.includes('--hard'));
}
const SQL_SEARCH_COMMANDS = new Set(['grep', 'egrep', 'fgrep', 'rg']);
const SQL_PASSIVE_PIPE_TARGETS = new Set([
  ...SQL_SEARCH_COMMANDS,
  'head',
  'tail',
  'wc',
  'cut',
]);
function isPassiveSearchPipeline(raw: string) {
  if (/[$`\\]/.test(raw)) return false;
  const unquoted = stripQuotedStrings(raw);
  if (/[\n\r;&<>(){}*?[\]'"]|\|\|/.test(unquoted.replace(/''|""/g, '')))
    return false;
  if (/--(?:pre|hostname-bin)\b/.test(raw.replace(/["']/g, ''))) return false;
  if (
    process.env.RIPGREP_CONFIG_PATH &&
    quoteAwareSegments(raw).some(
      (words) => words[0] === 'rg' && words[1] !== '--no-config',
    )
  )
    return false;
  const segments = unquoted
    .split('|')
    .map((segment: string) => segment.trim().split(/\s+/)[0]);
  return (
    SQL_SEARCH_COMMANDS.has(segments[0]!) &&
    segments.slice(1).every((name) => SQL_PASSIVE_PIPE_TARGETS.has(name!))
  );
}
function isDestructiveBash(command: any, { searchExemption = false } = {}) {
  const raw = String(command || '');
  const executable = stripHeredocBodies(raw);
  const flattened = explodeSubshells(stripQuotedStrings(executable));
  const sqlIsData = searchExemption && isPassiveSearchPipeline(raw);
  if (!sqlIsData && DESTRUCTIVE_SQL.test(flattened)) return true;
  const extra = getExtraDestructiveRegex();
  if (extra && extra.test(flattened)) return true;
  const bodies = collectExecutableBodies(executable);
  for (const body of bodies) {
    for (const rawSeg of body
      .split(/[;|&]+/)
      .map((s: string) => s.trim())
      .filter(Boolean)) {
      if (isDestructiveFindExec(rawSeg)) return true;
    }
  }
  const segments = bodies.flatMap(splitCommandSegments);
  for (const segment of segments) {
    const stripped = stripQuotedStrings(segment);
    if (!sqlIsData && DESTRUCTIVE_SQL.test(stripped)) return true;
    if (extra && extra.test(stripped)) return true;
    if (isDestructiveRmOrGit(tokenize(segment))) return true;
  }
  if (isDestructiveQuoteAware(executable)) return true;
  return false;
}
function classifyDestructiveCommand(toolName: any, command: string) {
  if (String(toolName || '').toLowerCase() !== 'bash') return [];
  return isDestructiveBash(command, { searchExemption: true })
    ? ['operation-evidence.bash-compatible-destructive']
    : [];
}
function normalizeEnvValue(value: string | undefined) {
  return String(value || '')
    .trim()
    .toLowerCase();
}
function isOperationEvidenceDisabled() {
  if (normalizeEnvValue(process.env.OPERATION_EVIDENCE_DISABLED) === '1') {
    return true;
  }
  return CLAUDE_DISABLE_VALUES.has(
    normalizeEnvValue(process.env.CLAUDE_OPERATION_EVIDENCE),
  );
}
function sanitizeSessionKey(value: any) {
  const raw = String(value || '').trim();
  if (!raw) {
    return '';
  }
  const sanitized = raw.replace(/[^a-zA-Z0-9_-]/g, '_');
  if (sanitized && sanitized.length <= 64) {
    return sanitized;
  }
  return hashSessionKey('sid', raw);
}
function hashSessionKey(prefix: string, value: string) {
  return `${prefix}-${crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 24)}`;
}
function resolveSessionKey(data: Record<string, any> | undefined) {
  const directCandidates = [
    data && data.session_id,
    data && data.sessionId,
    data && data.session && data.session.id,
    process.env.CLAUDE_SESSION_ID,
  ];
  for (const candidate of directCandidates) {
    const sanitized = sanitizeSessionKey(candidate);
    if (sanitized) {
      return sanitized;
    }
  }
  const transcriptPath =
    (data && (data.transcript_path || data.transcriptPath)) ||
    process.env.CLAUDE_TRANSCRIPT_PATH;
  if (transcriptPath && String(transcriptPath).trim()) {
    return hashSessionKey('tx', path.resolve(String(transcriptPath).trim()));
  }
  const projectFingerprint = process.env.CLAUDE_PROJECT_DIR || process.cwd();
  return hashSessionKey('proj', path.resolve(projectFingerprint));
}
function idleWindowForKey(sessionKey: string) {
  return sessionKey.startsWith(PROJECT_KEY_PREFIX)
    ? SESSION_TIMEOUT_MS
    : SESSION_ID_TIMEOUT_MS;
}
function getStateFile(data?: Record<string, any>) {
  if (!activeStateFile) {
    const sessionKey = resolveSessionKey(data!);
    activeSessionKey = sessionKey;
    activeStateFile = path.join(STATE_DIR, `state-${sessionKey}.json`);
    activeIdleWindowMs = idleWindowForKey(sessionKey);
  }
  return activeStateFile;
}
function loadState() {
  const stateFile = getStateFile();
  try {
    if (fs.existsSync(stateFile)) {
      const state = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      const lastActive = state.last_active || 0;
      if (Date.now() - lastActive > activeIdleWindowMs) {
        try {
          fs.unlinkSync(stateFile);
        } catch (_) {}
        return { checked: [], last_active: Date.now() };
      }
      return state;
    }
  } catch (_) {}
  return { checked: [], last_active: Date.now() };
}
function pruneCheckedEntries(checked: string[]) {
  if (checked.length <= MAX_CHECKED_ENTRIES) {
    return checked;
  }
  const preserved = checked.includes(ROUTINE_BASH_SESSION_KEY)
    ? [ROUTINE_BASH_SESSION_KEY]
    : [];
  const sessionKeys = checked.filter(
    (k: string) => k.startsWith('__') && k !== ROUTINE_BASH_SESSION_KEY,
  );
  const fileKeys = checked.filter((k: string) => !k.startsWith('__'));
  const remainingSessionSlots = Math.max(
    MAX_SESSION_KEYS - preserved.length,
    0,
  );
  const cappedSession = sessionKeys.slice(-remainingSessionSlots);
  const remainingFileSlots = Math.max(
    MAX_CHECKED_ENTRIES - preserved.length - cappedSession.length,
    0,
  );
  const cappedFiles = fileKeys.slice(-remainingFileSlots);
  return [...preserved, ...cappedSession, ...cappedFiles];
}
function saveState(state: EvidenceState) {
  const stateFile = getStateFile();
  let tmpFile = null;
  try {
    fs.mkdirSync(STATE_DIR, { recursive: true });
    let mergedChecked = Array.isArray(state.checked) ? state.checked : [];
    let mergedLastActive =
      typeof state.last_active === 'number' ? state.last_active : 0;
    let mergedDenials = getDenialCount(state);
    let mergedCredited = getCreditedCount(state);
    let mergedDirGates = getDirGates(state);
    let mergedBatchLocks = getBatchLocks(state);
    let mergedDenialsByClass = getClassCounts(state, 'denials_by_class');
    let mergedCreditedByClass = getClassCounts(state, 'credited_by_class');
    let mergedSiblingAllows = getSiblingAllowCount(state);
    let mergedCapAllows = getCapAllowCount(state);
    let mergedTrivialAllows = getTrivialAllowCount(state);
    let mergedReadonlyPasses = getRoutineReadonlyPassCount(state);
    try {
      if (fs.existsSync(stateFile)) {
        const diskState = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
        if (Array.isArray(diskState.checked)) {
          mergedChecked = Array.from(
            new Set([...diskState.checked, ...mergedChecked]),
          );
        }
        if (typeof diskState.last_active === 'number') {
          mergedLastActive = Math.max(mergedLastActive, diskState.last_active);
        }
        mergedDenials = Math.max(mergedDenials, getDenialCount(diskState));
        mergedCredited = Math.max(mergedCredited, getCreditedCount(diskState));
        mergedDirGates = mergeDirGates(getDirGates(diskState), mergedDirGates);
        mergedBatchLocks = mergeBatchLocks(
          getBatchLocks(diskState),
          mergedBatchLocks,
        );
        mergedDenialsByClass = mergeClassCounts(
          getClassCounts(diskState, 'denials_by_class'),
          mergedDenialsByClass,
        );
        mergedCreditedByClass = mergeClassCounts(
          getClassCounts(diskState, 'credited_by_class'),
          mergedCreditedByClass,
        );
        mergedSiblingAllows = Math.max(
          mergedSiblingAllows,
          getSiblingAllowCount(diskState),
        );
        mergedCapAllows = Math.max(
          mergedCapAllows,
          getCapAllowCount(diskState),
        );
        mergedTrivialAllows = Math.max(
          mergedTrivialAllows,
          getTrivialAllowCount(diskState),
        );
        mergedReadonlyPasses = Math.max(
          mergedReadonlyPasses,
          getRoutineReadonlyPassCount(diskState),
        );
      }
    } catch (_) {}
    const finalState = {
      checked: pruneCheckedEntries(mergedChecked),
      last_active: Math.max(mergedLastActive, Date.now()),
      fact_force_denials: mergedDenials,
      fact_force_credited: mergedCredited,
      dir_gates: capDirGates(mergedDirGates),
      batch_locks: capBatchLocks(mergedBatchLocks),
      denials_by_class: mergedDenialsByClass,
      credited_by_class: mergedCreditedByClass,
      sibling_allows: mergedSiblingAllows,
      cap_allows: mergedCapAllows,
      trivial_allows: mergedTrivialAllows,
      routine_readonly_passes: mergedReadonlyPasses,
    };
    tmpFile = `${stateFile}.tmp.${process.pid}.${crypto.randomBytes(4).toString('hex')}`;
    fs.writeFileSync(tmpFile, JSON.stringify(finalState, null, 2), 'utf8');
    fs.renameSync(tmpFile, stateFile);
    tmpFile = null;
    return true;
  } catch (_) {
    if (tmpFile) {
      try {
        fs.unlinkSync(tmpFile);
      } catch (_) {}
    }
    return false;
  }
}
function markChecked(key: string) {
  const state = loadState();
  if (!state.checked.includes(key)) {
    state.checked.push(key);
    return saveState(state);
  }
  return true;
}
const DEFAULT_FULL_DENIALS = 3;
function getFullDenialBudget() {
  const raw = Number.parseInt(
    process.env.OPERATION_EVIDENCE_FACT_FORCE_FULL_DENIALS || '',
    10,
  );
  if (Number.isInteger(raw) && raw >= 0) {
    return raw;
  }
  return DEFAULT_FULL_DENIALS;
}
const MAX_DENIALS_PATTERN = /^\d+$/;
const MAX_DENIALS_WARN_VALUE_CHARS = 64;
let maxDenialsWarnedFor: string | null = null;
function warnMalformedMaxDenials(raw: string) {
  if (raw === maxDenialsWarnedFor) return;
  maxDenialsWarnedFor = raw;
  const chars = Array.from(sanitizePath(raw));
  const shown =
    chars.length > MAX_DENIALS_WARN_VALUE_CHARS
      ? `${chars.slice(0, MAX_DENIALS_WARN_VALUE_CHARS - 3).join('')}...`
      : chars.join('');
  try {
    process.stderr.write(
      `[Fact-Forcing Gate] ignoring malformed OPERATION_EVIDENCE_FACT_FORCE_MAX_DENIALS=${shown}; the denial cap is not active.\n`,
    );
  } catch (_) {}
}
function getMaxDenialBudget() {
  const raw = process.env.OPERATION_EVIDENCE_FACT_FORCE_MAX_DENIALS || '';
  if (!raw) return Number.POSITIVE_INFINITY;
  const trimmed = raw.trim();
  if (MAX_DENIALS_PATTERN.test(trimmed)) {
    const parsed = Number(trimmed);
    if (Number.isSafeInteger(parsed)) return parsed;
  }
  warnMalformedMaxDenials(raw);
  return Number.POSITIVE_INFINITY;
}
function markCheckedWith(
  key: string,
  update: (state: EvidenceState) => { state: EvidenceState; value: any },
) {
  const loaded = loadState();
  const withKey = loaded.checked.includes(key)
    ? loaded
    : { ...loaded, checked: [...loaded.checked, key] };
  const { state, value } = update(withKey);
  return { ok: saveState(state), value };
}
function markCheckedAndCountDenial(
  key: string,
  {
    cls,
    dirGate,
    denied = null,
    cap = Number.POSITIVE_INFINITY,
  }: {
    cls?: string;
    dirGate?: { key: string; turn?: string | null; first: string } | null;
    denied?: DeniedCall | null;
    cap?: number;
  } = {},
) {
  const { ok, value: denials } = markCheckedWith(
    key,
    (state: EvidenceState) => {
      if (getDenialCount(state) >= cap) {
        return {
          state: { ...state, cap_allows: getCapAllowCount(state) + 1 },
          value: null,
        };
      }
      const ordinal = getDenialCount(state) + 1;
      const next = {
        ...state,
        fact_force_denials: ordinal,
        ...(cls
          ? {
              denials_by_class: incrementClassCount(
                getClassCounts(state, 'denials_by_class'),
                cls,
              ),
            }
          : {}),
        ...(dirGate
          ? {
              dir_gates: withEntry(getDirGates(state), dirGate.key, {
                turn: dirGate.turn || null,
                at: Date.now(),
                first: dirGate.first,
                ordinal,
                ...(denied
                  ? {
                      call: denied.call,
                      seen: denied.seen,
                      ...(denied.batch ? { batch: denied.batch } : {}),
                    }
                  : {}),
              }),
            }
          : {}),
        ...(denied
          ? {
              batch_locks: withEntry(getBatchLocks(state), key, {
                ...denied,
                at: Date.now(),
              } as unknown as {
                batch?: any;
                call?: any;
                seen?: any;
                turn: any;
                at: number;
                first: any;
                ordinal: number;
              }),
            }
          : {}),
      };
      return { state: next, value: ordinal };
    },
  );
  return { ok, denials };
}
function markCheckedAndCountCredit(key: string, cls: any) {
  return markCheckedWith(key, (state: EvidenceState) => ({
    state: {
      ...state,
      fact_force_credited: getCreditedCount(state) + 1,
      ...(cls
        ? {
            credited_by_class: incrementClassCount(
              getClassCounts(state, 'credited_by_class'),
              cls,
            ),
          }
        : {}),
    },
    value: undefined,
  })).ok;
}
const TRIVIAL_CLASSES = new Set(['code', 'test', 'prose']);
function countTrivialAllow() {
  const state = loadState();
  return saveState({
    ...state,
    trivial_allows: getTrivialAllowCount(state) + 1,
  });
}
function needsProfile(toolName: string, cls: string) {
  return (
    targetClass().questionsUseProfile(cls) ||
    ((toolName === 'Edit' || toolName === 'MultiEdit') &&
      TRIVIAL_CLASSES.has(cls)) ||
    isMetricsEnabled()
  );
}
function isTrivialChange(
  cls: string,
  restricted: any,
  profile: { known: boolean; trivial: boolean },
) {
  return (
    !restricted &&
    TRIVIAL_CLASSES.has(cls) &&
    Boolean(profile) &&
    profile.known === true &&
    profile.trivial === true
  );
}
function countRoutineReadonlyPass() {
  const state = loadState();
  return saveState({
    ...state,
    routine_readonly_passes: getRoutineReadonlyPassCount(state) + 1,
  });
}
const SIBLING_NO_TURN_WINDOW_MS = 120 * 1000;
function markCheckedAndCountSibling(key: string) {
  return markCheckedWith(key, (state: EvidenceState) => ({
    state: { ...state, sibling_allows: getSiblingAllowCount(state) + 1 },
    value: undefined,
  })).ok;
}
function findSiblingGate(key: string, turnId: any, now = Date.now()) {
  const gates = getDirGates(loadState());
  if (!Object.hasOwn(gates, key)) return null;
  const entry = gates[key];
  const age = now - entry.at;
  if (!(age >= 0) || entry.ordinal < 1) return null;
  if (turnId) return entry.turn === turnId ? entry : null;
  return entry.turn === null && age <= SIBLING_NO_TURN_WINDOW_MS ? entry : null;
}
function isChecked(key: string) {
  const state = loadState();
  const keys = Array.isArray(key) ? key : [key];
  const found = keys.some((k) => state.checked.includes(k));
  if (found && Date.now() - (state.last_active || 0) > READ_HEARTBEAT_MS) {
    saveState(state);
  }
  return found;
}
(function pruneStaleFiles() {
  try {
    const files = fs.readdirSync(STATE_DIR);
    const now = Date.now();
    for (const f of files) {
      const isStateFile =
        f.startsWith('state-') &&
        (f.endsWith('.json') || f.includes('.json.tmp.'));
      if (!isStateFile) continue;
      const fp = path.join(STATE_DIR, f);
      const window = f.endsWith('.json')
        ? idleWindowForKey(f.slice('state-'.length))
        : SESSION_TIMEOUT_MS;
      try {
        const stat = fs.statSync(fp);
        if (now - stat.mtimeMs > window * 2) {
          fs.unlinkSync(fp);
        }
      } catch (_) {}
    }
  } catch (_) {}
})();
const ASCII_CONTROL_MAX = 0x1f;
const ASCII_DELETE = 0x7f;
const C1_CONTROLS = [0x80, 0x9f];
const BIDI_MARKS = [0x200e, 0x200f];
const BIDI_EMBEDDINGS = [0x202a, 0x202e];
const BIDI_ISOLATES = [0x2066, 0x2069];
const ZERO_WIDTHS = [0x200b, 0x200d];
const WORD_JOINER = 0x2060;
const BYTE_ORDER_MARK = 0xfeff;
const SOFT_HYPHEN = 0x00ad;
const VARIATION_SELECTORS = [0xfe00, 0xfe0f];
const VARIATION_SUPPLEMENTS = [0xe0100, 0xe01ef];
const TAG_BLOCK = [0xe0000, 0xe007f];
const MONGOLIAN_VOWEL_SEPARATOR = 0x180e;
const HANGUL_CHOSEONG_FILLER = 0x115f;
const HANGUL_JUNGSEONG_FILLER = 0x1160;
const HANGUL_FILLER = 0x3164;
const INVISIBLE_MATH_OPERATORS = [0x2061, 0x2064];
const LINE_SEPARATOR = 0x2028;
const PARAGRAPH_SEPARATOR = 0x2029;
const SANITIZED_PATH_MAX_LENGTH = 500;
function inRange(code: number, [lo, hi]: number[]) {
  return code >= lo! && code <= hi!;
}
function sanitizePath(filePath: any) {
  let sanitized = '';
  for (const char of String(filePath || '')) {
    sanitized += isUnsafePathCodePoint(char.codePointAt(0)) ? ' ' : char;
  }
  return sanitized.trim().slice(0, SANITIZED_PATH_MAX_LENGTH);
}
function isUnsafePathCodePoint(code: number | undefined) {
  return (
    isAsciiControlCodePoint(code!) ||
    isBidiOverrideCodePoint(code) ||
    code === LINE_SEPARATOR ||
    code === PARAGRAPH_SEPARATOR ||
    isDangerousInvisibleCodePoint(code!)
  );
}
function isAsciiControlCodePoint(code: number) {
  return (
    code <= ASCII_CONTROL_MAX ||
    code === ASCII_DELETE ||
    inRange(code, C1_CONTROLS)
  );
}
function isBidiOverrideCodePoint(code: any) {
  return (
    inRange(code, BIDI_MARKS) ||
    inRange(code, BIDI_EMBEDDINGS) ||
    inRange(code, BIDI_ISOLATES)
  );
}
function isDangerousInvisibleCodePoint(code: number) {
  return (
    inRange(code, ZERO_WIDTHS) ||
    code === WORD_JOINER ||
    code === BYTE_ORDER_MARK ||
    code === SOFT_HYPHEN ||
    inRange(code, VARIATION_SELECTORS) ||
    inRange(code, VARIATION_SUPPLEMENTS) ||
    inRange(code, TAG_BLOCK) ||
    code === MONGOLIAN_VOWEL_SEPARATOR ||
    code === HANGUL_CHOSEONG_FILLER ||
    code === HANGUL_JUNGSEONG_FILLER ||
    code === HANGUL_FILLER ||
    inRange(code, INVISIBLE_MATH_OPERATORS)
  );
}
function normalizeForMatch(value: string) {
  return String(value || '')
    .replace(/\\/g, '/')
    .toLowerCase();
}
function isReadOnlyGitIntrospection(command: any) {
  const trimmed = String(command || '').trim();
  if (!trimmed || /[\r\n;&|><`$()]/.test(trimmed)) return false;
  if (splitCommandSegments(trimmed).length !== 1) return false;
  const tokens = tokenizeAllowlistedShellWords(trimmed);
  if (!tokens || commandBasename(tokens[0]) !== 'git' || tokens.length < 2)
    return false;
  const check = READ_ONLY_GIT_SUBCOMMANDS.get(tokens[1]!.toLowerCase());
  return check ? check(tokens.slice(2)) : false;
}
const READ_ONLY_GIT_SHOW_REF = /^[a-zA-Z0-9._:/ -]+$/;
const READ_ONLY_GIT_DIFF_ARGS = new Set([
  '--name-only',
  '--name-status',
  '--cached',
  '--staged',
  '--stat',
]);
function isReadOnlyGitShow(args: string[]) {
  if (args.length === 1) {
    const arg = args[0];
    if (arg === '--stat' || arg === '--name-only') return true;
    return !arg!.startsWith('--') && READ_ONLY_GIT_SHOW_REF.test(arg!);
  }
  if (args.length === 2) {
    const [first, second] = args;
    return (
      !first!.startsWith('--') &&
      READ_ONLY_GIT_SHOW_REF.test(first!) &&
      (second === '--stat' || second === '--name-only')
    );
  }
  return false;
}
const READ_ONLY_GIT_SUBCOMMANDS = new Map([
  [
    'status',
    (args: any[]) =>
      args.every((arg: string) =>
        ['--porcelain', '--short', '--branch'].includes(arg),
      ),
  ],
  [
    'diff',
    (args: any[]) =>
      args.length === 0 ||
      (args.length <= 2 &&
        args.every((arg: string) => READ_ONLY_GIT_DIFF_ARGS.has(arg))),
  ],
  [
    'log',
    (args: any[]) =>
      args.every(
        (arg: string) => arg === '--oneline' || /^--max-count=\d+$/.test(arg),
      ),
  ],
  ['show', isReadOnlyGitShow],
  [
    'branch',
    (args: string[]) => args.length === 1 && args[0] === '--show-current',
  ],
  [
    'rev-parse',
    (args: string[]) =>
      args.length === 2 &&
      args[0] === '--abbrev-ref' &&
      /^head$/i.test(args[1]!),
  ],
]);
const PRIOR_FACTS_NOTICE =
  'Facts stated before this denial, including in the message that sent this call, are not counted. ';
const RETRY_LINE =
  PRIOR_FACTS_NOTICE +
  'Present the facts in your reply now, then retry the same operation.';
const DESTRUCTIVE_RETRY_LINE =
  PRIOR_FACTS_NOTICE +
  'Present the facts in your reply now, then resend the identical command verbatim (any edit, added flag, chained command, or split path counts as a new attempt).';
function batchSiblingWarning(safePath: string, locked = false) {
  if (locked) {
    return (
      `Other edits to ${safePath} from this batch are denied too. Earlier edits may already have been applied. ` +
      'Re-read the file and resend every denied edit with the retry.'
    );
  }
  return (
    `If this call was sent in a parallel batch, other edits to ${safePath} from that batch ` +
    'may already have been applied. Re-read the file before building on them.'
  );
}
function sameBatchSiblingGateMsg(filePath: any, gate: { first: any }) {
  return (
    `[Fact-Forcing Gate] The write of ${sanitizePath(gate.first)} in this same batch was denied at first touch, ` +
    `so the new file ${sanitizePath(filePath)} in the same directory is denied too. ` +
    'Present the facts that denial asked for, then resend every denied write from this batch.'
  );
}
function sameBatchGateMsg(filePath: any) {
  const safe = sanitizePath(filePath);
  return (
    `[Fact-Forcing Gate] An earlier edit to ${safe} in this same batch was denied at first touch, ` +
    `so this one is denied too. Earlier edits may already have been applied. ` +
    'Re-read the file, present the facts that denial asked for, then resend every denied edit to this file from this batch.'
  );
}
function questionOptions() {
  return {
    externalContract: CLAUDE_ENABLE_VALUES.has(
      normalizeEnvValue(
        process.env.OPERATION_EVIDENCE_EXTERNAL_CONTRACT_QUESTION,
      ),
    ),
  };
}
function firstTouchGateMsg(
  filePath: any,
  isWrite: any,
  cls: any,
  profile: any,
  locked = false,
) {
  const safe = sanitizePath(filePath);
  const questions = questionIdsFor(
    cls,
    isWrite,
    profile,
    questionOptions(),
  ).map(questionText);
  return [
    '[Fact-Forcing Gate]',
    '',
    `Before ${isWrite ? 'creating' : 'editing'} ${safe}, present these facts:`,
    '',
    ...questions.map(
      (question: any, index: number) => `${index + 1}. ${question}`,
    ),
    '',
    batchSiblingWarning(safe, locked),
    '',
    RETRY_LINE,
  ].join('\n');
}
function condensedGateMsg(
  action: string,
  filePath: any,
  ordinal: any,
  {
    cls = 'code',
    targetNote = '',
    profile = null,
    missNote = '',
    locked = false,
  } = {},
) {
  const safe = sanitizePath(filePath);
  const hint = condensedHintFor(
    cls,
    action === 'creation',
    profile!,
    questionOptions(),
  );
  return (
    `[Fact-Forcing Gate] (denial #${ordinal} this session) First ${action} of ${safe}: ` +
    `${hint} ` +
    `${batchSiblingWarning(safe, locked)} ` +
    (missNote ? `${missNote} ` : '') +
    (targetNote ? `${targetNote} ` : '') +
    (showRecoveryHints()
      ? '(Use OPERATION_EVIDENCE_EXEMPT_GLOBS for path-scoped exemptions; OPERATION_EVIDENCE_FACT_FORCE_MAX_DENIALS caps denials per session; CLAUDE_OPERATION_EVIDENCE=off disables this gate.)'
      : '')
  );
}
const SENSITIVE_TARGET_NOTE =
  'Sensitive target: prior-search credit, sibling collapse, and the denial cap do not apply.';
const HARD_LINKED_TARGET_NOTE =
  'Hard-linked target: prior-search credit, sibling collapse, and the denial cap do not apply.';
function withNoteBeforeRetry(message: string, note: string) {
  if (!note) return message;
  const at = message.lastIndexOf(RETRY_LINE);
  if (at < 0) return `${message}\n\n${note}`;
  return `${message.slice(0, at)}${note}\n\n${message.slice(at)}`;
}
function restrictedTargetNote(sensitive: any, linked: boolean) {
  if (sensitive) return SENSITIVE_TARGET_NOTE;
  return linked ? HARD_LINKED_TARGET_NOTE : '';
}
function denialReason(
  sensitive: any,
  linked: boolean,
  missNote: string,
  miss: { reason: any },
) {
  if (sensitive) return 'sensitive';
  if (linked) return 'hard-linked';
  return missNote ? `near-miss:${miss.reason}` : 'first-touch';
}
function firstTouchDenial(
  filePath: any,
  {
    isWrite,
    denials,
    cls,
    sensitive,
    linked = false,
    profile,
    miss,
    reason,
    locked = false,
  }: {
    isWrite: any;
    denials: any;
    cls: any;
    sensitive: any;
    linked: any;
    profile: any;
    miss: any;
    reason?: string;
    locked?: boolean;
  },
) {
  const targetNote = restrictedTargetNote(sensitive, linked);
  const missNote = targetNote ? '' : closestMissNote(miss);
  recordDecision(
    'deny',
    reason || denialReason(sensitive, linked, missNote, miss),
    {
      target: filePath,
      cls,
      sensitive,
      profile,
      questions: questionIdsFor(cls, isWrite, profile, questionOptions()),
    },
  );
  if (denials > getFullDenialBudget()) {
    const action = isWrite ? 'creation' : 'edit';
    return denyResult(
      condensedGateMsg(action, filePath, denials, {
        cls,
        targetNote,
        profile,
        missNote,
        locked,
      }),
      { includeRecoveryHint: false },
    );
  }
  const message = withNoteBeforeRetry(
    firstTouchGateMsg(filePath, isWrite, cls, profile, locked),
    missNote,
  );
  return denyResult(
    targetNote ? withNoteBeforeRetry(message, targetNote) : message,
    {
      narrowRecoveryHint: EDIT_WRITE_NARROW_RECOVERY_HINT,
    },
  );
}
function destructiveBashMsg() {
  return [
    '[Fact-Forcing Gate]',
    '',
    'Destructive command detected. Before running, present:',
    '',
    '1. List all files/data this command will modify or delete',
    '2. Write a one-line rollback procedure',
    "3. Quote the user's current instruction verbatim",
    '',
    DESTRUCTIVE_RETRY_LINE,
  ].join('\n');
}
function routineShellMsg() {
  return [
    '[Fact-Forcing Gate]',
    '',
    `Before the first Bash command this session, present these facts:`,
    '',
    '1. The current user request in one sentence',
    '2. What this specific command verifies or produces',
    '',
    RETRY_LINE,
  ].join('\n');
}
function withRecoveryHint(
  message: any,
  hookIds = [EDIT_WRITE_HOOK_ID],
  narrowRecoveryHint = '',
) {
  if (!showRecoveryHints()) return message;
  const recoveryLines = narrowRecoveryHint ? [narrowRecoveryHint, ''] : [];
  return [
    message,
    '',
    ...recoveryLines,
    `Recovery: if OperationEvidence is blocking setup or repair work, run this session with \`CLAUDE_OPERATION_EVIDENCE=off\`.`,
  ].join('\n');
}
function isSubagentInvocation(data: Record<string, any> | undefined) {
  if (!data || typeof data !== 'object') {
    return false;
  }
  const candidates = [
    data.agent_id,
    data.agentId,
    data.parent_tool_use_id,
    data.parentToolUseId,
  ];
  return candidates.some(
    (candidate) => typeof candidate === 'string' && candidate.trim(),
  );
}
function denyResult(
  reason: string,
  options: {
    hookIds?: string[];
    includeRecoveryHint?: boolean;
    narrowRecoveryHint?: string;
  } = {},
) {
  const includeRecoveryHint = options.includeRecoveryHint !== false;
  const hookIds =
    Array.isArray(options.hookIds) && options.hookIds.length > 0
      ? options.hookIds
      : [EDIT_WRITE_HOOK_ID];
  const narrowRecoveryHint =
    typeof options.narrowRecoveryHint === 'string'
      ? options.narrowRecoveryHint
      : '';
  return {
    stdout: JSON.stringify({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: includeRecoveryHint
          ? withRecoveryHint(reason, hookIds, narrowRecoveryHint)
          : reason,
      },
    }),
    exitCode: 0,
  };
}
const STATE_PERSISTENCE_WARNING =
  '[Fact-Forcing Gate] OperationEvidence state could not be persisted. Check OPERATION_EVIDENCE_STATE_DIR or filesystem permissions.';
function withPersistenceWarning(
  result:
    | { stdout: string; exitCode: number }
    | { stderr: string; exitCode: number },
  persisted: boolean,
) {
  return persisted ? result : { ...result, stderr: STATE_PERSISTENCE_WARNING };
}
function allowWithStateWarning() {
  recordDecision('pass', 'state-error');
  return {
    stderr: `${STATE_PERSISTENCE_WARNING} Allowing this operation to avoid a permanent retry loop.`,
    exitCode: 0,
  };
}
const CREDIT_DETAIL_MAX_CHARS = 80;
function creditNote(
  match: { detail: any; callsAgo: number; name: any },
  filePath: any,
) {
  const chars = Array.from(sanitizePath(match.detail).replace(/\s+/g, ' '));
  const detail =
    chars.length > CREDIT_DETAIL_MAX_CHARS
      ? `${chars.slice(0, CREDIT_DETAIL_MAX_CHARS - 3).join('')}...`
      : chars.join('');
  const calls = `${match.callsAgo} tool call${match.callsAgo === 1 ? '' : 's'} ago`;
  return (
    `[Fact-Forcing Gate] Prior search seen in this turn (${match.name} ${detail}, ${calls}); ` +
    `first-touch check satisfied for ${sanitizePath(filePath)}.`
  );
}
const MISS_DETAIL_MAX_CHARS = 60;
const MISS_REASON_TEXT = Object.freeze({
  'same-batch':
    'it was sent in the same batch as this call, so its result was not seen yet',
  lookup:
    'it only looked this file up by its own name, so it found nothing that uses it',
  excluded: 'its filters exclude this file',
  'out-of-scope': 'its search path does not contain this file',
  'stdin-only': 'it searched piped input, not the tree',
  'not-a-search': 'only Glob, Grep, LS and shell search commands count',
  'generic-stem': 'this file name is too generic to match a search',
});
function closestMissNote(miss: {
  reason: PropertyKey;
  detail: any;
  name: any;
}) {
  if (!miss || !Object.hasOwn(MISS_REASON_TEXT, miss.reason)) return '';
  const chars = Array.from(
    sanitizePath(miss.detail).replace(/\s+/g, ' ').trim(),
  );
  const detail =
    chars.length > MISS_DETAIL_MAX_CHARS
      ? `${chars.slice(0, MISS_DETAIL_MAX_CHARS - 3).join('')}...`
      : chars.join('');
  return `Closest search this turn did not count (${sanitizePath(miss.name)} ${detail}): ${MISS_REASON_TEXT[miss.reason as keyof typeof MISS_REASON_TEXT]}.`;
}
function isMissingOnDisk(resolved: fs.PathLike) {
  try {
    fs.lstatSync(resolved);
    return false;
  } catch (error) {
    return Boolean(error) && (error as NodeJS.ErrnoException).code === 'ENOENT';
  }
}
function isNewFileTarget(filePath: any, data: Record<string, any> | undefined) {
  try {
    const target = resolveTargetPath(filePath, data as unknown as { cwd: any });
    return Boolean(target) && isMissingOnDisk(target!.resolved);
  } catch (_) {
    return false;
  }
}
function newFileGateKey(
  filePath: any,
  data: Record<string, any> | undefined,
  cls: any,
) {
  try {
    const dir = collapseGateDir(filePath, data, cls);
    return dir ? dirGateKey(cls, dir) : null;
  } catch (_) {
    return null;
  }
}
function trivialNote(filePath: any) {
  return (
    `[Fact-Forcing Gate] Comment or whitespace-only change to ${sanitizePath(filePath)}; no first-touch check needed. ` +
    'The next change to this file that alters code is still checked.'
  );
}
function siblingNote(gate: { first: any; ordinal: any }) {
  return (
    `[Fact-Forcing Gate] Sibling of ${sanitizePath(gate.first)} (gated earlier at denial #${gate.ordinal} this session); ` +
    'proceeding without a repeat denial.'
  );
}
function allowanceFacts(filePath: any, data: Record<string, any> | undefined) {
  const sensitive = isSensitiveTargetFor(
    filePath,
    data as unknown as { cwd: string },
  );
  const linked = !sensitive && isHardLinkedTargetFor(filePath, data);
  return { sensitive, linked, restricted: sensitive || linked };
}
function subagentGateKey(
  fileKey: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  return `__subagent__${crypto.createHash('sha256').update(fileKey).digest('hex').slice(0, 16)}`;
}
function subagentRestrictedDenial(
  filePath: any,
  data: Record<string, any> | undefined,
  isWrite: boolean,
) {
  const { sensitive, linked, restricted } = allowanceFacts(filePath, data);
  if (!restricted) return null;
  const fileKey = canonicalPathKey(filePath, data);
  const subKey = subagentGateKey(fileKey);
  if (isChecked([fileKey, filePath, subKey] as unknown as string)) return null;
  const cls = classifyTargetFor(filePath, data);
  const { ok, denials } = markCheckedAndCountDenial(subKey, { cls });
  if (!ok) return allowWithStateWarning();
  const reason = sensitive ? 'subagent-sensitive' : 'subagent-hard-linked';
  return firstTouchDenial(filePath, {
    isWrite,
    denials,
    cls,
    sensitive,
    linked,
    profile: null,
    miss: null,
    reason,
  });
}
const MAX_CONTEXT_FILE_BYTES = 1024 * 1024;
function readTargetText(filePath: any, data: Record<string, any> | undefined) {
  let fd = null;
  try {
    const target = resolveTargetPath(filePath, data as unknown as { cwd: any });
    if (!target) return null;
    fd = fs.openSync(
      target.resolved,
      fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK || 0),
    );
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CONTEXT_FILE_BYTES) return null;
    const buffer = Buffer.alloc(stat.size);
    let read = 0;
    while (read < buffer.length) {
      const n = fs.readSync(fd, buffer, read, buffer.length - read, read);
      if (n === 0) break;
      read += n;
    }
    return buffer.toString('utf8', 0, read).replace(/\r\n/g, '\n');
  } catch (_) {
    return null;
  } finally {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch (_) {}
    }
  }
}
function changeProfileFor(
  toolName: string,
  filePath: any,
  edits: any[],
  content: string | undefined,
  data: Record<string, any> | undefined,
) {
  const tool = toolName === 'Write' ? 'Write' : 'Edit';
  const fileText = tool === 'Edit' ? readTargetText(filePath, data) : null;
  return profileChange({
    filePath,
    tool,
    edits,
    content,
    fileText,
  } as Parameters<typeof profileChange>[0]);
}
function multiEditEntries(toolInput: { edits: any; file_path: any }) {
  const edits = Array.isArray(toolInput.edits) ? toolInput.edits : [];
  const shared =
    typeof toolInput.file_path === 'string' ? toolInput.file_path : '';
  return edits.map((edit: { file_path: any }) =>
    edit && typeof edit === 'object' && !edit.file_path && shared
      ? { ...edit, file_path: shared }
      : edit,
  );
}
function entriesFor(
  edits: any[],
  fileKey: any,
  data: Record<string, any> | undefined,
) {
  return edits.filter(
    (edit: { file_path: any }) =>
      edit &&
      typeof edit.file_path === 'string' &&
      canonicalPathKey(edit.file_path, data) === fileKey,
  );
}
let pendingMetrics: { keys: any; entries: any; tool?: any; data?: any } | null =
  null;
function isMetricsEnabled() {
  return CLAUDE_ENABLE_VALUES.has(
    normalizeEnvValue(process.env.OPERATION_EVIDENCE_METRICS),
  );
}
function recordDecision(
  decision: string,
  reason: string,
  fields: DecisionFields = {},
) {
  if (!pendingMetrics) return;
  if (fields.key !== undefined) {
    if (pendingMetrics.keys.has(fields.key)) return;
    pendingMetrics.keys.add(fields.key);
  }
  pendingMetrics.entries.push({ ...fields, decision, reason });
}
function targetFacts(
  entry: { target: any; cls: undefined; sensitive: boolean | undefined },
  data: Record<string, any> | undefined,
) {
  if (!entry.target) {
    return {
      cls: entry.cls === undefined ? null : entry.cls,
      sensitive: entry.sensitive === true,
    };
  }
  try {
    return {
      cls:
        entry.cls === undefined
          ? classifyTargetFor(entry.target, data)
          : entry.cls,
      sensitive:
        entry.sensitive === undefined
          ? isSensitiveTargetFor(
              entry.target,
              data as unknown as { cwd: string },
            )
          : entry.sensitive,
    };
  } catch (_) {
    return { cls: null, sensitive: false };
  }
}
function flushMetrics() {
  const batch = pendingMetrics;
  pendingMetrics = null;
  if (!batch || batch.entries.length === 0) return;
  try {
    const now = Date.now();
    const events = batch.entries.map(
      (entry: { decision: any; reason: any; questions: any; profile: any }) =>
        metricsEvent({
          sessionKey: activeSessionKey,
          tool: batch.tool,
          ...targetFacts(
            entry as unknown as {
              target: any;
              cls: undefined;
              sensitive: boolean | undefined;
            },
            batch.data,
          ),
          decision: entry.decision,
          reason: entry.reason,
          questions: entry.questions,
          profile: entry.profile,
          now,
        }),
    );
    appendMetrics(STATE_DIR, events);
  } catch (_) {}
}
function exemptReason(filePath: any, data: Record<string, any> | undefined) {
  if (!filePath) return 'no-path';
  return isExemptPath(filePath, data) ? 'exempt-glob' : '';
}
function run(rawInput: any) {
  pendingMetrics = null;
  try {
    return gate(rawInput);
  } finally {
    flushMetrics();
  }
}
function gate(rawInput: string) {
  let data;
  try {
    data = typeof rawInput === 'string' ? JSON.parse(rawInput) : rawInput;
  } catch (_) {
    return rawInput;
  }
  if (isOperationEvidenceDisabled()) {
    return rawInput;
  }
  activeStateFile = null;
  getStateFile(data);
  const rawToolName = data.tool_name || '';
  const toolInput = data.tool_input || {};
  const toolName = TOOL_MAP[rawToolName.toLowerCase()] || rawToolName;
  if (isMetricsEnabled()) {
    pendingMetrics = { tool: toolName, data, entries: [], keys: new Set() };
  }
  let turnScanner:
    | null
    | (() => {
        turnId: any;
        searches: any[];
        batchIds: Map<any, any>;
        resultIds: Set<unknown>;
        newestMessageId: any;
        shellCommands: any;
        reads: any[];
      } | null)
    | (() => null) = null;
  const ctx = {
    rawInput,
    data,
    toolInput,
    toolName,
    inSubagent: isSubagentInvocation(data),
    getTurnScan: () =>
      (turnScanner || (turnScanner = createTurnScanner(data)))(),
  };
  if (
    toolName === 'Edit' ||
    toolName === 'Write' ||
    toolName === 'NotebookEdit'
  )
    return gateSingleEdit(ctx as unknown as GateContext);
  if (toolName === 'MultiEdit')
    return gateMultiEdit(ctx as unknown as GateContext);
  if (toolName === 'Bash') return gateShell(ctx as unknown as GateContext);
  return rawInput;
}
const TOOL_MAP: Record<string, any> = {
  edit: 'Edit',
  write: 'Write',
  multiedit: 'MultiEdit',
  notebookedit: 'NotebookEdit',
  bash: 'Bash',
};
function gateSingleEdit(ctx: GateContext) {
  const { toolName, toolInput, data, rawInput, inSubagent } = ctx;
  const filePath =
    (toolName === 'NotebookEdit'
      ? toolInput.notebook_path
      : toolInput.file_path) || '';
  const exempt = exemptReason(filePath, data);
  if (exempt) {
    recordDecision('pass-exempt', exempt, { target: filePath });
    return rawInput;
  }
  if (inSubagent) {
    const denial = subagentRestrictedDenial(
      filePath,
      data,
      toolName === 'Write',
    );
    if (!denial)
      recordDecision('pass-subagent', 'subagent', { target: filePath });
    return denial || rawInput;
  }
  const fileKey = canonicalPathKey(filePath, data);
  if (!isChecked([fileKey, filePath] as unknown as string))
    return firstTouchSingleEdit(ctx, filePath, fileKey);
  const { denial, persisted } = sameBatchDenial(ctx, filePath, fileKey);
  if (denial) return withPersistenceWarning(denial, persisted);
  if (!persisted) return allowWithStateWarning();
  recordDecision('pass-checked', 'checked', { target: filePath });
  return rawInput;
}
function pendingDeniedCall(ctx: GateContext) {
  const denied = turnScan().deniedCallFor(ctx.getTurnScan!(), ctx.data);
  return isDeniedCall(denied) ? denied : null;
}
function inferenceEnded(
  scan: {
    resultIds: { has: (arg0: any) => any };
    batchIds: { get: (arg0: any) => any };
    newestMessageId: any;
  },
  denied: DeniedCall | null,
) {
  if (
    !denied!.turn ||
    !scan ||
    !(scan.resultIds instanceof Set) ||
    !(scan.batchIds instanceof Map) ||
    currentTurnId(scan as unknown as Pick<TurnScan, 'turnId'> | null) !==
      denied!.turn
  )
    return false;
  if (scan.resultIds.has(denied!.call)) return true;
  const newest = scan.newestMessageId;
  const previous =
    denied!.batch || scan.batchIds.get(denied!.call) || denied!.seen;
  return typeof newest === 'string' && newest !== '' && newest !== previous;
}
function inDeniedBatch(ctx: GateContext, denied: DeniedCall | null) {
  if (!isDeniedCall(denied)) return { sameBatch: false, persisted: true };
  const scan = ctx.getTurnScan!();
  const located =
    scan && scan.batchIds instanceof Map
      ? scan.batchIds.get(denied!.call!)
      : null;
  const batch =
    denied!.batch ||
    (typeof located === 'string' && located.length <= 128 && located
      ? located
      : undefined);
  const ended =
    denied!.inference_ended === true || inferenceEnded(scan!, denied);
  const enriched = {
    ...denied,
    ...(batch ? { batch } : {}),
    ...(ended ? { inference_ended: true } : {}),
  };
  let persisted = true;
  if (batch !== denied!.batch || (ended && denied!.inference_ended !== true)) {
    const state = loadState();
    const enrich = (entries: ArrayLike<unknown> | { [s: string]: unknown }) =>
      Object.fromEntries(
        Object.entries(entries).map(([key, entry]) => [
          key,
          (entry as { call: any }).call === denied!.call &&
          (entry as { turn: any }).turn === denied!.turn
            ? {
                ...(entry as Record<string, unknown>),
                ...(batch ? { batch } : {}),
                ...(ended ? { inference_ended: true } : {}),
              }
            : entry,
        ]),
      );
    const next = {
      ...state,
      batch_locks: enrich(getBatchLocks(state)),
      dir_gates: enrich(getDirGates(state)),
    };
    persisted = saveState(next) || saveState(next);
  }
  return {
    sameBatch: turnScan().isSameBatchAsDenied(scan, ctx.data, enriched),
    persisted,
  };
}
function sameBatchDenial(
  ctx: GateContext,
  filePath: any,
  fileKey: PropertyKey,
) {
  const locks = getBatchLocks(loadState());
  if (!Object.hasOwn(locks, fileKey)) return { denial: null, persisted: true };
  const { sameBatch, persisted } = inDeniedBatch(ctx, locks[fileKey]);
  if (!sameBatch) return { denial: null, persisted };
  recordDecision('batch-deny', 'same-batch', {
    target: filePath,
    key: fileKey,
  } as unknown as DecisionFields | undefined);
  return {
    denial: denyResult(sameBatchGateMsg(filePath), {
      includeRecoveryHint: false,
    }),
    persisted,
  };
}
function singleEditProfile(
  ctx: GateContext,
  filePath: any,
  cls: any,
  restricted: any,
) {
  const { toolName, toolInput, data } = ctx;
  if (restricted || toolName === 'NotebookEdit' || !needsProfile(toolName, cls))
    return null;
  return changeProfileFor(
    toolName,
    filePath,
    [toolInput],
    toolInput.content,
    data,
  );
}
function newFileCollapse(
  ctx: GateContext,
  filePath: any,
  cls: any,
  isNewFile: boolean,
  restricted: any,
) {
  if (!isNewFile || restricted) return { sibling: null, dirGate: undefined };
  const turnId = currentTurnId(ctx.getTurnScan!());
  const collapsible =
    turnId !== null ||
    !transcriptPathFor(
      ctx.data as unknown as { transcript_path: any; transcriptPath: any },
    );
  const gateKey = collapsible ? newFileGateKey(filePath, ctx.data, cls) : null;
  const sibling = gateKey ? findSiblingGate(gateKey, turnId) : null;
  const dirGate = gateKey
    ? { key: gateKey, turn: turnId, first: sanitizePath(filePath) }
    : undefined;
  return { sibling, dirGate };
}
function firstTouchSingleEdit(ctx: GateContext, filePath: any, fileKey: any) {
  const { toolName, data, rawInput, getTurnScan } = ctx;
  const isNewFile = toolName === 'Write' && isNewFileTarget(filePath, data);
  const cls = classifyTargetFor(filePath, data);
  const { sensitive, linked, restricted } = allowanceFacts(filePath, data);
  const credit = restricted
    ? null
    : findCreditingSearch(getTurnScan!()!, filePath, isNewFile, data);
  if (credit) {
    if (!markCheckedAndCountCredit(fileKey, cls)) {
      return allowWithStateWarning();
    }
    recordDecision('credit', 'prior-search', {
      target: filePath,
      cls,
      sensitive,
    });
    return {
      additionalContext: creditNote(
        credit as unknown as { detail: any; callsAgo: number; name: any },
        filePath,
      ),
      exitCode: 0,
    };
  }
  const profile = singleEditProfile(ctx, filePath, cls, restricted);
  if (toolName === 'Edit' && isTrivialChange(cls, restricted, profile!)) {
    if (!countTrivialAllow()) {
      return allowWithStateWarning();
    }
    recordDecision('trivial', 'comment-whitespace', {
      target: filePath,
      cls,
      sensitive,
      profile,
    });
    return { additionalContext: trivialNote(filePath), exitCode: 0 };
  }
  const { sibling, dirGate } = newFileCollapse(
    ctx,
    filePath,
    cls,
    isNewFile,
    restricted,
  );
  const siblingBatch = sibling
    ? inDeniedBatch(ctx, sibling)
    : { sameBatch: false, persisted: true };
  if (siblingBatch.sameBatch) {
    recordDecision('batch-deny', 'same-batch-dir', {
      target: filePath,
      cls,
      sensitive,
      profile,
    });
    return withPersistenceWarning(
      denyResult(sameBatchSiblingGateMsg(filePath, sibling), {
        includeRecoveryHint: false,
      }),
      siblingBatch.persisted,
    );
  }
  if (!siblingBatch.persisted) return allowWithStateWarning();
  if (sibling) {
    if (!markCheckedAndCountSibling(fileKey)) {
      return allowWithStateWarning();
    }
    recordDecision('sibling', 'same-turn-dir', {
      target: filePath,
      cls,
      sensitive,
      profile,
    });
    return { additionalContext: siblingNote(sibling), exitCode: 0 };
  }
  const cap = restricted ? Number.POSITIVE_INFINITY : getMaxDenialBudget();
  const denied = pendingDeniedCall(ctx);
  const { ok, denials } = markCheckedAndCountDenial(fileKey, {
    cls,
    dirGate,
    denied,
    cap,
  } as unknown as
    | {
        cls?: string;
        dirGate?: { key: string; turn?: string | null; first: string } | null;
        denied?: DeniedCall | null;
        cap?: number;
      }
    | undefined);
  if (!ok) {
    return allowWithStateWarning();
  }
  if (denials === null) {
    recordDecision('cap', 'max-denials', {
      target: filePath,
      cls,
      sensitive,
      profile,
    });
    return rawInput;
  }
  const miss = restricted
    ? null
    : findClosestMiss(getTurnScan!()!, filePath, isNewFile, data);
  return firstTouchDenial(filePath, {
    isWrite: toolName === 'Write',
    denials,
    cls,
    sensitive,
    linked,
    profile,
    miss,
    locked: denied !== null,
  });
}
function gateMultiEdit(ctx: GateContext) {
  const { toolInput, data, rawInput, inSubagent } = ctx;
  const edits = multiEditEntries(
    toolInput as unknown as { edits: any; file_path: any },
  );
  if (inSubagent) return gateMultiEditSubagent(edits, data, rawInput);
  const batch = { notes: [], trivialKeys: new Set() };
  let persisted = true;
  for (const edit of edits) {
    const filePath = (edit && edit.file_path) || '';
    const exempt = exemptReason(filePath, data);
    if (exempt) {
      recordDecision('pass-exempt', exempt, {
        target: filePath,
        key: `exempt:${filePath}`,
      });
      continue;
    }
    const fileKey = canonicalPathKey(filePath, data);
    if (batch.trivialKeys.has(fileKey)) continue;
    if (isChecked([fileKey, filePath] as unknown as string)) {
      const checked = sameBatchDenial(ctx, filePath, fileKey);
      persisted = persisted && checked.persisted;
      if (checked.denial)
        return withPersistenceWarning(checked.denial, persisted);
      recordDecision('pass-checked', 'checked', {
        target: filePath,
        key: fileKey,
      });
      continue;
    }
    const result = firstTouchMultiEdit(ctx, edits, filePath, fileKey, batch);
    if (result) return withPersistenceWarning(result, persisted);
  }
  if (batch.notes.length > 0) {
    return withPersistenceWarning(
      { additionalContext: batch.notes, exitCode: 0 } as unknown as
        | { stdout: string; exitCode: number }
        | { stderr: string; exitCode: number },
      persisted,
    );
  }
  return persisted ? rawInput : allowWithStateWarning();
}
function gateMultiEditSubagent(
  edits: any[],
  data: Record<string, any> | undefined,
  rawInput: any,
) {
  for (const edit of edits) {
    const filePath = (edit && edit.file_path) || '';
    if (!filePath || isExemptPath(filePath, data)) continue;
    const denial = subagentRestrictedDenial(filePath, data, false);
    if (denial) return denial;
  }
  recordDecision('pass-subagent', 'subagent');
  return rawInput;
}
function firstTouchMultiEdit(
  ctx: GateContext,
  edits: any[],
  filePath: any,
  fileKey: any,
  batch: { notes: any; trivialKeys: any },
) {
  const { data, getTurnScan } = ctx;
  const cls = classifyTargetFor(filePath, data);
  const { sensitive, linked, restricted } = allowanceFacts(filePath, data);
  const credit = restricted
    ? null
    : findCreditingSearch(getTurnScan!()!, filePath, false, data);
  if (credit) {
    if (!markCheckedAndCountCredit(fileKey, cls)) {
      return allowWithStateWarning();
    }
    recordDecision('credit', 'prior-search', {
      target: filePath,
      cls,
      sensitive,
      key: fileKey,
    });
    batch.notes.push(
      creditNote(
        credit as unknown as { detail: any; callsAgo: number; name: any },
        filePath,
      ),
    );
    return null;
  }
  const profile =
    restricted || !needsProfile('MultiEdit', cls)
      ? null
      : changeProfileFor(
          'Edit',
          filePath,
          entriesFor(edits, fileKey, data),
          undefined,
          data,
        );
  if (isTrivialChange(cls, restricted, profile!)) {
    if (!countTrivialAllow()) {
      return allowWithStateWarning();
    }
    batch.trivialKeys.add(fileKey);
    recordDecision('trivial', 'comment-whitespace', {
      target: filePath,
      cls,
      sensitive,
      profile,
      key: fileKey,
    });
    batch.notes.push(trivialNote(filePath));
    return null;
  }
  const cap = restricted ? Number.POSITIVE_INFINITY : getMaxDenialBudget();
  const denied = pendingDeniedCall(ctx);
  const { ok, denials } = markCheckedAndCountDenial(fileKey, {
    cls,
    denied,
    cap,
  });
  if (!ok) {
    return allowWithStateWarning();
  }
  if (denials === null) {
    recordDecision('cap', 'max-denials', {
      target: filePath,
      cls,
      sensitive,
      profile,
      key: fileKey,
    });
    return null;
  }
  const miss = restricted
    ? null
    : findClosestMiss(getTurnScan!()!, filePath, false, data);
  return firstTouchDenial(filePath, {
    isWrite: false,
    denials,
    cls,
    sensitive,
    linked,
    profile,
    miss,
    locked: denied !== null,
  });
}
function gateShell(ctx: GateContext) {
  const { toolName, toolInput, rawInput } = ctx;
  const command = toolInput.command || '';
  if (isReadOnlyGitIntrospection(command)) {
    recordDecision('pass', 'readonly-git');
    return rawInput;
  }
  if (classifyDestructiveCommand(toolName, command).length > 0)
    return gateDestructiveShell(command, rawInput);
  if (isRoutineBashGateDisabled()) {
    recordDecision('pass-exempt', 'routine-disabled');
    return rawInput;
  }
  if (!isChecked(ROUTINE_BASH_SESSION_KEY))
    return gateRoutineShell(toolName, command, rawInput);
  recordDecision('pass-checked', 'routine-checked');
  return rawInput;
}
function gateDestructiveShell(
  command: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
  rawInput: any,
) {
  const key =
    '__destructive__' +
    crypto.createHash('sha256').update(command).digest('hex').slice(0, 16);
  if (isChecked(key)) {
    recordDecision('pass-checked', 'destructive-retry');
    return rawInput;
  }
  if (!markChecked(key)) {
    return allowWithStateWarning();
  }
  recordDecision('destructive-deny', 'destructive');
  return denyResult(destructiveBashMsg(), { includeRecoveryHint: false });
}
function gateRoutineShell(toolName: any, command: any, rawInput: any) {
  if (isReadOnlyShellCommand(toolName, command)) {
    if (!countRoutineReadonlyPass()) {
      return allowWithStateWarning();
    }
    recordDecision('routine-readonly', 'readonly');
    return rawInput;
  }
  if (!markChecked(ROUTINE_BASH_SESSION_KEY)) {
    return allowWithStateWarning();
  }
  recordDecision('routine-deny', 'first-command');
  return denyResult(routineShellMsg(), {
    hookIds: [BASH_HOOK_ID],
    narrowRecoveryHint: ROUTINE_BASH_NARROW_RECOVERY_HINT,
  });
}
const classifyTarget = (
  ...args: Parameters<ReturnType<typeof targetClass>['classifyTarget']>
) => targetClass().classifyTarget(...args);
const scanCurrentTurn = (
  ...args: Parameters<ReturnType<typeof turnScan>['scanCurrentTurn']>
) => turnScan().scanCurrentTurn(...args);
export {
  run,
  classifyDestructiveCommand,
  findCreditingSearch,
  findClosestMiss,
  classifyTarget,
  classifyTargetFor,
  isReadOnlyShellCommand,
  scanCurrentTurn,
};
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run, { blockTruncated: true });
}
