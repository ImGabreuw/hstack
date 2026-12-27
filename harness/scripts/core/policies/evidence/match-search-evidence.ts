interface SearchContext {
  resolveDir: (...parts: any[]) => string;
  resolveNative: (...parts: any[]) => string;
  targetKey: string;
  targetDir: string;
}
interface StemMatcher {
  test(text: string): boolean;
}
interface SearchRecord {
  name: string;
  input: Record<string, any>;
  callsAgo?: number;
  messageId?: string;
}
interface SearchScan {
  searches?: SearchRecord[];
  reads?: { name: string; path: string; callsAgo: number }[];
  shellCommands?: any[];
  batchIds?: Map<string, string>;
  newestMessageId?: string | null;
}
interface EvidenceItem {
  texts: string[];
  dirs?: any[];
  dirsMustExist?: boolean;
  scopes?: any[];
  scope?: any;
  scopeExact?: boolean;
  operands?: any[];
  opaque?: boolean;
  exclusions?: any[];
  includes?: any[];
  pathPattern?: any;
  scopePatterns?: any[];
  [key: string]: any;
}
import fs from 'node:fs';
import path from 'node:path';
import {
  WINDOWS_PATH_PATTERN,
  classifyTargetFor,
} from './classify-operation-target.ts';
import { excludedBatchId } from '../../context/scan-current-turn.ts';
import {
  isInsideDir,
  valueFlagsFor,
  grepToolFilters,
  shellSearchFilters,
  filtersAdmitTarget,
  includesAdmitTarget,
  pathPatternFor,
  confinedToTargetName,
} from '../shell/filter-search-commands.ts';
const SHELL_SEARCH_COMMANDS = new Set([
  'rg',
  'grep',
  'egrep',
  'fgrep',
  'git',
  'find',
  'fd',
  'ls',
  'tree',
]);
const GIT_SEARCH_SUBCOMMANDS = new Set(['grep', 'ls-files']);
const DIRECTORY_CHANGE_COMMANDS = new Set(['cd', 'pushd', 'popd', 'chdir']);
const PATTERN_FIRST_SEARCHES = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'git grep',
  'fd',
]);
const RECURSIVE_BY_DEFAULT = new Set([
  'rg',
  'git grep',
  'git ls-files',
  'find',
  'fd',
  'tree',
]);
const GREP_FAMILY = new Set(['grep', 'egrep', 'fgrep']);
const PATTERN_VALUE_FLAGS = new Set(['-e', '-f', '--regexp', '--file']);
const PATTERN_FLAG_SEARCHES = new Set([
  'grep',
  'egrep',
  'fgrep',
  'rg',
  'git grep',
]);
const GENERIC_STEMS = new Set([
  'index',
  'main',
  'init',
  '__init__',
  'utils',
  'util',
  'types',
  'readme',
  'test',
  'tests',
  'config',
  'mod',
  'lib',
  'setup',
  'app',
  'spec',
  'helpers',
  'common',
]);
const MIN_STEM_LENGTH = 4;
const MAX_SEARCH_COMMAND_CHARS = 8192;
const AMBIGUOUS_SHELL_PATTERN = /`|\$\(|[<>]\(|<</;
const GLOB_CHARS_PATTERN = /[*?[{]/;
function bareStem(filePath: string, data: any) {
  const base = (String(filePath).split(/[\\/]/).pop() || '').toLowerCase();
  const ext = path.posix.extname(base);
  const stem = ext ? base.slice(0, -ext.length) : base;
  if (classifyTargetFor(filePath, data) !== 'test') return stem;
  if (stem.endsWith('.test') || stem.endsWith('.spec'))
    return stem.slice(0, -5);
  if (ext === '.py' && stem.startsWith('test_')) return stem.slice(5);
  if ((ext === '.py' || ext === '.go') && stem.endsWith('_test'))
    return stem.slice(0, -5);
  return stem;
}
function eligibleStem(filePath: string, data: any) {
  const stem = bareStem(filePath, data);
  return stem.length >= MIN_STEM_LENGTH && !GENERIC_STEMS.has(stem)
    ? stem
    : null;
}
function inputMayMention(input: Record<string, any>, word: string | null) {
  if (!input || typeof input !== 'object') return false;
  let text = '';
  for (const value of Object.values(input)) {
    if (typeof value === 'string') text += `\n${value}`;
  }
  return text
    .toLowerCase()
    .replace(/["'\\]/g, '')
    .includes(word!);
}
function stemMatcher(stem: StemMatcher | null) {
  if (!stem) return null;
  return {
    test: (text: any) => containsWord(String(text), stem as unknown as string),
  };
}
function isStemWordChar(ch: string | undefined) {
  return (
    ch !== undefined && ((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9'))
  );
}
function containsWord(text: string, word: string) {
  for (
    let at = text.indexOf(word);
    at !== -1;
    at = text.indexOf(word, at + 1)
  ) {
    if (
      !isStemWordChar(text[at - 1]) &&
      !isStemWordChar(text[at + word.length])
    )
      return true;
  }
  return false;
}
function dirContext(targetPath: string, data: { cwd: any }) {
  const base =
    (data && typeof data.cwd === 'string' && data.cwd) ||
    process.env.CLAUDE_PROJECT_DIR ||
    process.cwd();
  const isWin =
    WINDOWS_PATH_PATTERN.test(base) || WINDOWS_PATH_PATTERN.test(targetPath);
  const paths = isWin ? path.win32 : path.posix;
  if (!paths.isAbsolute(base)) return null;
  const resolveNative = (...parts: any[]) => paths.resolve(base, ...parts);
  const resolveDir = (...parts: any[]) => {
    const dir = resolveNative(...parts).replace(/\\/g, '/');
    return isWin ? dir.toLowerCase() : dir;
  };
  const targetKey = resolveDir(targetPath);
  return {
    resolveDir,
    resolveNative,
    targetKey,
    targetDir: path.posix.dirname(targetKey),
  };
}
function isDirectoryNow(nativePath: fs.PathLike) {
  try {
    return fs.statSync(nativePath).isDirectory();
  } catch (_) {
    return false;
  }
}
function globLiteralPrefix(pattern: string) {
  const segments = pattern.split(/[\\/]/);
  const firstGlob = segments.findIndex((segment: string) =>
    GLOB_CHARS_PATTERN.test(segment),
  );
  const literal =
    firstGlob === -1 ? segments.slice(0, -1) : segments.slice(0, firstGlob);
  const joined = literal.join('/');
  return joined || (literal.length > 0 && pattern.startsWith('/') ? '/' : '');
}
function grepDetail(input: Record<string, any>) {
  const flags = [
    ['--glob', input.glob],
    ['--type', input.type],
  ].filter(([, value]) => typeof value === 'string' && value);
  return [input.pattern]
    .concat(flags.map(([flag, value]) => `${flag} ${value}`))
    .join(' ');
}
function stringsOf(...values: any[]) {
  return values.filter((value) => typeof value === 'string' && value);
}
function baseAfterDirectoryChange(
  base: string[] | string | null,
  lead: string,
  tokens: any[],
) {
  if (!['cd', 'chdir'].includes(lead) || tokens.length !== 2) return null;
  const dir = tokens[1];
  if (!dir || /^[-$~]/.test(dir) || GLOB_CHARS_PATTERN.test(dir)) return null;
  if (isAbsoluteShellPath(dir)) return [dir];
  return base === null ? null : base.concat(dir);
}
function isAbsoluteShellPath(arg: string) {
  return path.posix.isAbsolute(arg) || WINDOWS_PATH_PATTERN.test(arg);
}
function operandScopePath(arg: string) {
  if (!GLOB_CHARS_PATTERN.test(arg)) return arg;
  const segments = arg.split(/[\\/]/);
  const literal = segments.slice(
    0,
    segments.findIndex((segment: string) => GLOB_CHARS_PATTERN.test(segment)),
  );
  if (literal.length === 0) return '.';
  return literal.join('/') || '/';
}
function shellSearchScopes(
  kind: string,
  parsed: {
    operands: any;
    dirOperands?: any[];
    recursive?: boolean;
    stdin?: boolean;
  },
  base: string[] | string | null,
) {
  if (parsed.operands.length === 0)
    return { scopes: base === null ? [] : [base], patterns: [] };
  const scopes = [];
  const patterns = [];
  const options = { crossSegments: kind.startsWith('git '), ancestors: true };
  for (const operand of parsed.operands) {
    if (!operand || operand === '-' || /^[$~]/.test(operand)) continue;
    const scoped = operandScopePath(operand);
    const root = isAbsoluteShellPath(scoped) ? [] : base;
    if (root === null) continue;
    scopes.push(root.concat(scoped));
    patterns.push(
      operand.startsWith(':')
        ? null
        : pathPatternFor(root as unknown as string, operand, options),
    );
  }
  return { scopes, patterns };
}
function isRecursiveFlag(kind: string, arg: string) {
  if (arg === '--recursive' || arg === '--dereference-recursive')
    return GREP_FAMILY.has(kind) || kind === 'ls';
  if (!/^-[a-zA-Z]+$/.test(arg)) return false;
  if (GREP_FAMILY.has(kind)) return /[rR]/.test(arg);
  return kind === 'ls' && arg.includes('R');
}
function flagEffect(kind: string, args: { [x: string]: any }, i: number) {
  const arg = args[i];
  const values = valueFlagsFor(kind);
  const takesValue = (flag: string) =>
    values.has(flag) ||
    (kind === 'rg' && (flag === '-r' || flag === '--replace'));
  const isPatternFlag = (flag: string) =>
    PATTERN_FLAG_SEARCHES.has(kind) && PATTERN_VALUE_FLAGS.has(flag);
  const name = arg.split('=')[0];
  if (arg.startsWith('--') || kind === 'find' || takesValue(arg)) {
    return {
      consumes: !arg.includes('=') && takesValue(name) ? 1 : 0,
      patternFlag: isPatternFlag(name),
      pathFlag: false,
    };
  }
  for (let i = 1; i < arg.length; i++) {
    const flag = `-${arg[i]}`;
    if (takesValue(flag))
      return {
        consumes: i === arg.length - 1 ? 1 : 0,
        patternFlag: isPatternFlag(flag),
        pathFlag: false,
      };
  }
  return { consumes: 0, patternFlag: false, pathFlag: false };
}
function parseSearchArgs(kind: string, args: string[]) {
  const positionals = [];
  const pathValues = [];
  let recursive = RECURSIVE_BY_DEFAULT.has(kind);
  let patternGiven = false;
  let expressionStarted = false;
  let inputRedirect = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (/^\d*[<>]/.test(arg!)) {
      inputRedirect = /^\d*</.test(arg!);
      break;
    }
    if (arg!.includes('<')) {
      inputRedirect = true;
      break;
    }
    if (arg!.length > 1 && arg!.startsWith('-')) {
      expressionStarted = true;
      if (isRecursiveFlag(kind, arg!)) recursive = true;
      const effect = flagEffect(kind, args, i);
      if (effect.patternFlag) patternGiven = true;
      if (effect.pathFlag && i + 1 < args.length) pathValues.push(args[i + 1]);
      i += effect.consumes;
      continue;
    }
    if (kind === 'find' && (expressionStarted || arg === '(' || arg === '!')) {
      expressionStarted = true;
      continue;
    }
    positionals.push(arg);
  }
  const dirOperands =
    PATTERN_FIRST_SEARCHES.has(kind) && !patternGiven
      ? positionals.slice(1)
      : positionals;
  const operands = dirOperands.concat(pathValues);
  return {
    operands,
    dirOperands,
    recursive,
    stdin: inputRedirect && operands.length === 0,
  };
}
function shellDirCandidate(arg: string) {
  if (!arg || /^[$~]/.test(arg)) return '';
  const dir = arg.replace(/(?:[\\/]\*\*|[\\/]\*|[\\/])+$/, '');
  if (!dir || dir === '.' || GLOB_CHARS_PATTERN.test(dir)) return '';
  return dir;
}
function evidenceInScope(item: EvidenceItem, ctx: SearchContext) {
  if (item.scopes) {
    const covers = (parts: any) => {
      const scope = ctx.resolveDir(...parts);
      return scope === ctx.targetKey || isInsideDir(ctx.targetKey, scope);
    };
    if (!item.scopes.some(covers)) return false;
  }
  if (item.scope) {
    const scope = ctx.resolveDir(...item.scope);
    if (scope === ctx.targetKey || !isInsideDir(ctx.targetKey, scope))
      return false;
    if (item.scopeExact && ctx.targetDir !== scope) return false;
  }
  if (
    item.operands &&
    item.operands.length > 0 &&
    item.operands.every(
      (parts: any) => ctx.resolveDir(...parts) === ctx.targetKey,
    )
  ) {
    return false;
  }
  return true;
}
function stemCredits(
  item: EvidenceItem,
  ctx: SearchContext,
  stem: StemMatcher | null,
) {
  if (!includesAdmitTarget(item, ctx) || confinedToTargetName(item, ctx))
    return false;
  return item.texts.some((text: string) => stem!.test(text.toLowerCase()));
}
function evidenceNamesDir(item: EvidenceItem, ctx: SearchContext) {
  return item.dirs!.some(
    (parts: any) =>
      ctx.resolveDir(...parts) === ctx.targetDir &&
      (!item.dirsMustExist || isDirectoryNow(ctx.resolveNative(...parts))),
  );
}
const MIN_GENERIC_MISS_STEM = 3;
const MISS_RANK = Object.freeze({
  'same-batch': 0,
  lookup: 1,
  excluded: 2,
  'out-of-scope': 3,
  'stdin-only': 4,
  'not-a-search': 5,
  'generic-stem': 6,
});
function explicitPath(input: Record<string, any>) {
  return typeof input.path === 'string' && input.path ? input.path : '';
}
function globEvidence(input: Record<string, any>) {
  if (typeof input.pattern !== 'string' || !input.pattern) return [];
  const explicit = explicitPath(input);
  const prefix = globLiteralPrefix(input.pattern);
  const scope = [explicit || '.', prefix || '.'];
  if (!GLOB_CHARS_PATTERN.test(input.pattern)) {
    const lookup = [explicit || '.', input.pattern];
    return [
      {
        texts: [input.pattern],
        dirs: [],
        scope,
        scopeExact: true,
        operands: [lookup],
        detail: input.pattern,
      },
    ];
  }
  const dirs = prefix || explicit ? [scope] : [];
  const pathPattern = pathPatternFor(
    [explicit || '.'] as unknown as string,
    input.pattern,
  );
  return [
    { texts: [input.pattern], dirs, scope, detail: input.pattern, pathPattern },
  ];
}
function grepEvidence(input: Record<string, any>) {
  if (typeof input.pattern !== 'string' || !input.pattern) return [];
  const explicit = explicitPath(input);
  const detail = grepDetail(input);
  const filters = grepToolFilters(input.glob, input.type);
  return [
    {
      texts: stringsOf(
        input.pattern,
        ...(filters as typeof filters & { positives: string[] }).positives,
      ),
      dirs: explicit ? [[explicit]] : [],
      scope: [explicit || '.'],
      detail,
      pathIncludes: true,
      ...filters,
    },
  ];
}
function lsEvidence(input: Record<string, any>) {
  return stringsOf(input.path).map((dir) => ({
    texts: [],
    dirs: [[dir]],
    scope: [dir],
    detail: dir,
  }));
}
const TOOL_EVIDENCE = new Map<string, (input: Record<string, any>) => any[]>([
  ['Glob', globEvidence],
  ['Grep', grepEvidence],
  ['LS', lsEvidence],
]);
function searchHasMessage(search: SearchRecord) {
  return typeof search.messageId === 'string' && Boolean(search.messageId);
}
function creditingItem(
  items: any,
  ctx: SearchContext,
  stem: StemMatcher | null,
  allowDirMatch: any,
) {
  for (const item of items) {
    if (!evidenceInScope(item, ctx) || !filtersAdmitTarget(item, ctx, stem))
      continue;
    const byStem = stem !== null && stemCredits(item, ctx, stem);
    const byDir = Boolean(allowDirMatch) && evidenceNamesDir(item, ctx);
    if (byStem || byDir) return item;
  }
  return null;
}
function createSearchEvidence({
  quoteAwareSegments,
  commandBasename,
  SHELL_SEGMENT_SEPARATORS,
}: any) {
  function searchEvidence(
    search: SearchRecord,
    shellDirsTrusted: any,
    misses: any[],
  ) {
    const byTool = TOOL_EVIDENCE.get(search.name);
    if (byTool) return byTool(search.input);
    return shellSearchEvidence(
      search.input.command,
      search.name,
      shellDirsTrusted,
      misses,
    );
  }
  function segmentPipeFlags(input: Record<string, any>) {
    const flags = [];
    let quote = null;
    let escaped = false;
    let hasContent = false;
    let piped = false;
    for (const ch of String(input || '')) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
        hasContent = true;
      } else if (quote) {
        if (ch === quote) quote = null;
      } else if (ch === '"' || ch === "'") {
        quote = ch;
        hasContent = true;
      } else if (SHELL_SEGMENT_SEPARATORS.has(ch)) {
        if (hasContent) {
          flags.push(piped);
          piped = false;
          hasContent = false;
        }
        piped = piped || ch === '|';
      } else if (!/\s/.test(ch)) {
        hasContent = true;
      }
    }
    if (hasContent) flags.push(piped);
    return flags;
  }
  function shellSearchEvidence(
    rawCommand: string,
    toolName: string,
    dirsTrusted: any,
    misses: { texts: any[]; detail: any; reason: any }[],
  ) {
    if (
      typeof rawCommand !== 'string' ||
      !rawCommand ||
      rawCommand.length > MAX_SEARCH_COMMAND_CHARS
    )
      return [];
    if (AMBIGUOUS_SHELL_PATTERN.test(rawCommand)) return [];
    if (toolName !== 'Bash') return [];
    const command = rawCommand;
    const pipeFlags = segmentPipeFlags(
      command as unknown as Record<string, any>,
    );
    const evidence: {
      texts: any[];
      dirs: any[][];
      dirsMustExist: boolean;
      scopes: any[];
      scopePatterns: ({
        root: any;
        glob: string;
        crossSegments: boolean;
        ancestors: boolean;
      } | null)[];
      operands: any[][];
      detail: any;
      exclusions: any;
      includes: any;
      pathIncludes: boolean;
      opaque: any;
    }[] = [];
    let trusted = dirsTrusted;
    let base: string | string[] | null = dirsTrusted ? [] : null;
    quoteAwareSegments(command).forEach((tokens: any[], index: number) => {
      const lead = commandBasename(tokens[0]);
      if (DIRECTORY_CHANGE_COMMANDS.has(lead)) {
        trusted = false;
        base = baseAfterDirectoryChange(base, lead, tokens);
        return;
      }
      const miss = (reason: string) => {
        if (misses)
          misses.push({
            texts: [tokens.join(' ')],
            detail: tokens.join(' '),
            reason,
          });
      };
      if (
        !SHELL_SEARCH_COMMANDS.has(lead) ||
        (lead === 'git' && !GIT_SEARCH_SUBCOMMANDS.has(tokens[1]))
      ) {
        miss('not-a-search');
        return;
      }
      const kind = lead === 'git' ? `git ${tokens[1]}` : lead;
      const args = tokens.slice(lead === 'git' ? 2 : 1);
      const parsed = parseSearchArgs(kind, args);
      if (
        parsed.stdin ||
        (parsed.operands.length === 0 &&
          (!parsed.recursive || pipeFlags[index] !== false))
      ) {
        miss('stdin-only');
        return;
      }
      const { scopes, patterns } = shellSearchScopes(kind, parsed, base);
      if (scopes.length === 0) return;
      const filters: { dropped?: any; opaque?: any } & {
        exclusions?: any;
        includes?: any;
      } = shellSearchFilters(kind, args);
      const stemText = tokens
        .slice(0, tokens.length - args.length)
        .concat(args.filter((_: any, i: any) => !filters.dropped.has(i)))
        .join(' ');
      const dirs = trusted
        ? parsed.dirOperands
            .map(
              shellDirCandidate as unknown as (
                value: string | undefined,
                index: number,
                array: (string | undefined)[],
              ) => string,
            )
            .filter(Boolean)
            .map((dir) => [dir])
        : [];
      evidence.push({
        texts: [stemText],
        dirs,
        dirsMustExist: true,
        scopes,
        scopePatterns: patterns,
        operands: parsed.operands.map((op) => [op]),
        detail: tokens.join(' '),
        exclusions: filters.exclusions,
        includes: filters.includes,
        pathIncludes: kind === 'rg',
        opaque: filters.opaque,
      });
    });
    return evidence;
  }
  const evidenceCache = new WeakMap();
  const trustCache = new WeakMap();
  function cachedEvidence(search: SearchRecord, shellDirsTrusted: any) {
    if (!search || typeof search !== 'object') return { items: [], misses: [] };
    let byTrust = evidenceCache.get(search);
    if (!byTrust) {
      byTrust = new Map();
      evidenceCache.set(search, byTrust);
    }
    let entry = byTrust.get(shellDirsTrusted);
    if (!entry) {
      const misses: never[] = [];
      entry = {
        items: searchEvidence(search, shellDirsTrusted, misses),
        misses,
      };
      byTrust.set(shellDirsTrusted, entry);
    }
    return entry;
  }
  function shellDirsTrustedFor(scan: SearchScan) {
    if (!trustCache.has(scan))
      trustCache.set(scan, !turnChangesDirectory(scan.shellCommands!));
    return trustCache.get(scan);
  }
  function turnChangesDirectory(shellCommands: any[]) {
    if (!Array.isArray(shellCommands)) return false;
    return shellCommands.some((command) => {
      if (typeof command !== 'string') return false;
      if (command.length > MAX_SEARCH_COMMAND_CHARS) return true;
      return quoteAwareSegments(command).some((tokens: any[]) =>
        DIRECTORY_CHANGE_COMMANDS.has(commandBasename(tokens[0])),
      );
    });
  }
  function findCreditingSearch(
    scan: SearchScan,
    targetPath: any,
    allowDirMatch: any,
    data: any,
  ) {
    try {
      if (!scan || !Array.isArray(scan.searches) || scan.searches.length === 0)
        return null;
      if (typeof targetPath !== 'string' || !targetPath) return null;
      const ctx = dirContext(targetPath, data);
      if (!ctx) return null;
      const eligible = eligibleStem(targetPath, data);
      if (eligible === null && !allowDirMatch) return null;
      const stem = stemMatcher(eligible as unknown as StemMatcher | null);
      const excluded = excludedBatchId(
        scan as unknown as Parameters<typeof excludedBatchId>[0],
        data,
      );
      let shellDirsTrusted = null;
      for (const search of scan.searches) {
        if (!searchHasMessage(search) || search.messageId === excluded)
          continue;
        if (!allowDirMatch && !inputMayMention(search.input, eligible))
          continue;
        if (shellDirsTrusted === null)
          shellDirsTrusted = shellDirsTrustedFor(scan);
        const item = creditingItem(
          cachedEvidence(search, shellDirsTrusted).items,
          ctx,
          stem,
          allowDirMatch,
        );
        if (item)
          return {
            name: search.name,
            detail: item.detail,
            callsAgo: search.callsAgo,
          };
      }
      return null;
    } catch (_) {
      return null;
    }
  }
  function mentionsTarget(
    texts: any[],
    stem: StemMatcher | null,
    rawStem: StemMatcher | null,
  ) {
    const matcher = stem || rawStem;
    return (
      Boolean(matcher) &&
      texts.some(
        (text: string) =>
          typeof text === 'string' && matcher!.test(text.toLowerCase()),
      )
    );
  }
  function itemMiss(
    item: EvidenceItem,
    ctx: SearchContext,
    stem: StemMatcher | null,
    rawStem: StemMatcher | null,
    allowDirMatch: any,
    sameBatch: boolean,
  ) {
    if (stem === null)
      return mentionsTarget(item.texts, null, rawStem) ? 'generic-stem' : null;
    const byDir = Boolean(allowDirMatch) && evidenceNamesDir(item, ctx);
    const mentioned = mentionsTarget(item.texts, stem, null);
    if (!mentioned && !byDir) return null;
    const inScope = evidenceInScope(item, ctx);
    const admitted = filtersAdmitTarget(item, ctx, stem);
    const included = includesAdmitTarget(item, ctx);
    const lookup = included && confinedToTargetName(item, ctx);
    if (inScope && admitted && (byDir || (included && !lookup)))
      return sameBatch ? 'same-batch' : null;
    if (inScope && admitted && lookup) return 'lookup';
    if (!inScope) return 'out-of-scope';
    return 'excluded';
  }
  function missReason(
    miss: { texts: any; reason: any },
    stem: StemMatcher | null,
    rawStem: StemMatcher | null,
  ) {
    if (!mentionsTarget(miss.texts, stem, rawStem)) return null;
    return stem === null ? 'generic-stem' : miss.reason;
  }
  function considerReads(
    scan: SearchScan,
    ctx: SearchContext,
    stem: StemMatcher | null,
    consider: {
      (name: any, detail: any, reason: any): void;
      (arg0: string, arg1: any, arg2: string): void;
    },
  ) {
    for (const read of Array.isArray(scan.reads) ? scan.reads : []) {
      if (!read || typeof read.path !== 'string' || !read.path) continue;
      const readsTarget =
        ctx.resolveDir(read.path) === ctx.targetKey ||
        mentionsTarget([read.path], stem, null);
      if (readsTarget) consider('Read', read.path, 'not-a-search');
    }
  }
  function findClosestMiss(
    scan: SearchScan,
    targetPath: any,
    allowDirMatch: any,
    data: any,
  ) {
    try {
      if (
        !scan ||
        !Array.isArray(scan.searches) ||
        typeof targetPath !== 'string' ||
        !targetPath
      )
        return null;
      const ctx = dirContext(targetPath, data);
      if (!ctx) return null;
      const eligible = eligibleStem(targetPath, data);
      const stem = stemMatcher(eligible as unknown as StemMatcher | null);
      const bare = bareStem(targetPath, data);
      const rawStem =
        eligible === null && bare.length >= MIN_GENERIC_MISS_STEM
          ? stemMatcher(bare as unknown as StemMatcher | null)
          : null;
      const excluded = excludedBatchId(
        scan as unknown as Parameters<typeof excludedBatchId>[0],
        data,
      );
      let shellDirsTrusted = null;
      let best: { reason: any; name?: any; detail?: any } | null = null;
      const consider = (
        name: any,
        detail: any,
        reason: string | number | null,
      ) => {
        if (
          reason &&
          (best === null ||
            MISS_RANK[reason as keyof typeof MISS_RANK] <
              MISS_RANK[best.reason as keyof typeof MISS_RANK])
        )
          best = { name, detail, reason };
      };
      for (const search of scan.searches) {
        if (!search || !searchHasMessage(search)) continue;
        if (!allowDirMatch && (!bare || !inputMayMention(search.input, bare)))
          continue;
        if (shellDirsTrusted === null)
          shellDirsTrusted = shellDirsTrustedFor(scan);
        const { items, misses } = cachedEvidence(search, shellDirsTrusted);
        const sameBatch = search.messageId === excluded;
        for (const item of items)
          consider(
            search.name,
            item.detail,
            itemMiss(item, ctx, stem, rawStem, allowDirMatch, sameBatch),
          );
        for (const miss of misses)
          consider(search.name, miss.detail, missReason(miss, stem, rawStem));
      }
      considerReads(scan, ctx, stem, consider);
      return best;
    } catch (_) {
      return null;
    }
  }
  return { findCreditingSearch, findClosestMiss };
}
export { createSearchEvidence };
