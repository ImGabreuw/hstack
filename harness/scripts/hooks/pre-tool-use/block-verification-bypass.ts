interface ShellState {
  variables: Map<string, any>;
  exported: Set<string>;
  readonly: Set<string>;
}
interface PipelineSource {
  text?: string;
  opaque?: boolean;
  group?: boolean;
  context?: unknown;
}
import type {
  ScanBudget,
  ShellWord,
  ShellCommand,
} from '../../core/policies/shell/shell-command-scanner.ts';
import {
  createBudget,
  scanShell,
} from '../../core/policies/shell/shell-command-scanner.ts';
const MAX_STDIN = 1024 * 1024;
let raw = '';
function isHookRedirectConfigKey(key: string) {
  const normalized = key.toLowerCase();
  return (
    normalized === 'core.hookspath' ||
    normalized === 'include.path' ||
    /^includeif\..*\.path$/.test(normalized)
  );
}
function configKey(setting: string) {
  return setting.split('=', 1)[0];
}
const COMMIT_OPTIONS_WITH_VALUE = new Set([
  '-m',
  '--message',
  '-F',
  '--file',
  '-C',
  '--reuse-message',
  '-c',
  '--reedit-message',
  '--author',
  '--date',
  '--template',
  '--fixup',
  '--squash',
  '--pathspec-from-file',
  '--trailer',
]);
const COMMIT_OPTIONS_WITH_INLINE_VALUE = [
  '--message=',
  '--file=',
  '--reuse-message=',
  '--reedit-message=',
  '--author=',
  '--date=',
  '--template=',
  '--fixup=',
  '--squash=',
  '--pathspec-from-file=',
  '--trailer=',
];
const PUSH_OPTIONS_WITH_VALUE = new Set([
  '-o',
  '--push-option',
  '--receive-pack',
  '--exec',
  '--repo',
]);
function optionConsumesNextValue(value: string, optionsWithValue: Set<string>) {
  if (optionsWithValue.has(value)) return true;
  if (!value.startsWith('--') || value.length <= 2 || value.includes('='))
    return false;
  let matches = 0;
  for (const option of optionsWithValue) {
    if (option.startsWith('--') && option.startsWith(value)) matches++;
  }
  return matches === 1;
}
const COMMIT_SHORT_OPTIONS_WITH_VALUE = new Set(['m', 'F', 'C', 'c', 't']);
const COMMIT_SHORT_OPTIONS_WITH_OPTIONAL_VALUE = new Set(['u', 'S']);
function commitOptionConsumesNextValue(value: any) {
  if (isCommitNoVerifyShortFlag(value)) {
    return false;
  }
  if (optionConsumesNextValue(value, COMMIT_OPTIONS_WITH_VALUE)) {
    return true;
  }
  const shortValueOption = getCommitShortValueOption(value);
  return Boolean(shortValueOption && shortValueOption.consumesNextValue);
}
function commitOptionContainsInlineValue(value: string) {
  if (isCommitNoVerifyShortFlag(value)) {
    return false;
  }
  if (
    COMMIT_OPTIONS_WITH_INLINE_VALUE.some((prefix) => value.startsWith(prefix))
  ) {
    return true;
  }
  const shortValueOption = getCommitShortValueOption(value);
  return Boolean(shortValueOption && shortValueOption.containsInlineValue);
}
function getCommitShortValueOption(value: string) {
  if (!value.startsWith('-') || value.startsWith('--') || value === '-') {
    return null;
  }
  const options = value.slice(1);
  for (let i = 0; i < options.length; i++) {
    if (COMMIT_SHORT_OPTIONS_WITH_VALUE.has(options.charAt(i))) {
      return {
        consumesNextValue: i === options.length - 1,
        containsInlineValue: i < options.length - 1,
      };
    }
  }
  return null;
}
function isCommitNoVerifyShortFlag(value: string) {
  if (!value.startsWith('-') || value.startsWith('--') || value === '-') {
    return false;
  }
  const options = value.slice(1);
  for (let i = 0; i < options.length; i++) {
    const option = options.charAt(i);
    if (option === 'n') return true;
    if (COMMIT_SHORT_OPTIONS_WITH_VALUE.has(option)) return false;
    if (COMMIT_SHORT_OPTIONS_WITH_OPTIONAL_VALUE.has(option)) return false;
  }
  return false;
}
function isNoVerifyLongFlag(value: string) {
  return value.length >= '--no-v'.length && '--no-verify'.startsWith(value);
}
const GIT_BUILTINS_THAT_IGNORE_ALIASES = new Set(['diff', 'log', 'status']);
const PROTECTED_GIT_COMMANDS = new Set([
  'commit',
  'push',
  'merge',
  'cherry-pick',
  'rebase',
  'am',
]);
const GIT_GLOBAL_VALUES = new Set([
  '-c',
  '-C',
  '--config-env',
  '--work-tree',
  '--git-dir',
  '--namespace',
  '--super-prefix',
]);
const SHELLS = new Set(['sh', 'bash', 'dash', 'zsh', 'ksh']);
const DATA_COMMANDS = new Set([
  'echo',
  'printf',
  'cat',
  'tee',
  'grep',
  'head',
  'tail',
  'wc',
  'sort',
  'uniq',
  ':',
  'true',
  'false',
]);
const CONTROL_WORDS = new Set([
  '!',
  'if',
  'then',
  'elif',
  'while',
  'until',
  'do',
  'else',
]);
function basename(value: string) {
  return value.replace(/\\/g, '/').split('/').pop();
}
function isGitExecutable(value: any) {
  const name = basename(value)!.toLowerCase();
  return name === 'git' || name === 'git.exe';
}
function gitEnvironmentMatchesConfig(
  environment: Map<string, any>,
  budget: ScanBudget,
  matches: { (key: any): boolean; (key: any): boolean; (arg0: any): boolean },
) {
  const count = environment.get('GIT_CONFIG_COUNT') || '';
  budget.spend(count.length + environment.size + 1);
  const configured = /^[ \t\r\n\v\f]*\+?[0-9]+(?![\s\S])/.test(count)
    ? Number(count)
    : 0;
  if (
    configured > 0 &&
    configured <= 0x7fffffff &&
    configured <= environment.size / 2
  ) {
    let matched = false;
    let complete = true;
    for (let i = 0; i < configured; i++) {
      budget.spend();
      const key = environment.get(`GIT_CONFIG_KEY_${i}`);
      if (key === undefined || !environment.has(`GIT_CONFIG_VALUE_${i}`)) {
        complete = false;
        break;
      }
      budget.spend(key.length + 1);
      matched ||= matches(key);
    }
    if (complete && matched) return true;
  }
  const parameters = environment.get('GIT_CONFIG_PARAMETERS');
  if (parameters) {
    budget.spend(parameters.length + 1);
    for (const command of scanShell(parameters, budget).commands) {
      for (const word of command.words) {
        budget.spend(word.value.length + 1);
        if (matches(configKey(word.value))) return true;
      }
    }
  }
  return false;
}
function scanGitGlobalOptions(
  words: ShellWord[],
  budget: ScanBudget,
  start: number,
) {
  const keys = [];
  let index = start + 1;
  for (; index < words.length; index++) {
    const value = words[index]!.value;
    budget.spend(value.length + 1);
    if (!value.startsWith('-')) break;
    if (value === '--') {
      index++;
      break;
    }
    if (value === '-c' || value === '--config-env') {
      const setting = words[index + 1]?.value || '';
      budget.spend(setting.length + 1);
      keys.push(configKey(setting));
    } else if (value.startsWith('-c')) {
      keys.push(configKey(value.slice(2)));
    } else if (value.startsWith('--config-env=')) {
      keys.push(configKey(value.slice('--config-env='.length)));
    }
    if (GIT_GLOBAL_VALUES.has(value)) index++;
  }
  return { index, keys };
}
function findGitBypassFlag(
  words: ShellWord[],
  budget: ScanBudget,
  start: number,
  command: string,
) {
  let skipNext = false;
  for (let index = start; index < words.length; index++) {
    const value = words[index]!.value;
    budget.spend(value.length + 1);
    if (skipNext) {
      skipNext = false;
      continue;
    }
    if (value === '--') break;
    if (command === 'commit') {
      if (commitOptionConsumesNextValue(value)) {
        skipNext = true;
        continue;
      }
      if (commitOptionContainsInlineValue(value)) continue;
    }
    if (
      command === 'push' &&
      optionConsumesNextValue(value, PUSH_OPTIONS_WITH_VALUE)
    ) {
      skipNext = true;
      continue;
    }
    if (
      isNoVerifyLongFlag(value) ||
      (command === 'commit' && isCommitNoVerifyShortFlag(value))
    )
      return true;
  }
  return false;
}
function checkGitWords(
  words: ShellWord[],
  budget: ScanBudget,
  start: number,
  environment: Map<string, any>,
) {
  const { index, keys } = scanGitGlobalOptions(words, budget, start);
  const command = words[index]?.value;
  budget.spend((command?.length || 0) + 1);
  if (!command) return null;
  if (!PROTECTED_GIT_COMMANDS.has(command)) {
    if (GIT_BUILTINS_THAT_IGNORE_ALIASES.has(command)) return null;
    const aliasKey = `alias.${command.toLowerCase()}`;
    const aliasCommandKey = `${aliasKey}.command`;
    const matches = (key: string) => {
      const normalized = key.toLowerCase();
      return normalized === aliasKey || normalized === aliasCommandKey;
    };
    if (
      keys.some(
        matches as unknown as (
          value: string | undefined,
          index: number,
          array: (string | undefined)[],
        ) => unknown,
      ) ||
      gitEnvironmentMatchesConfig(environment, budget, matches)
    ) {
      return 'BLOCKED: Invoking a command-supplied Git alias is not allowed. Run the underlying Git command directly so its flags can be checked.';
    }
    return null;
  }
  if (
    keys.some(
      isHookRedirectConfigKey as unknown as (
        value: string | undefined,
        index: number,
        array: (string | undefined)[],
      ) => unknown,
    ) ||
    gitEnvironmentMatchesConfig(environment, budget, isHookRedirectConfigKey)
  ) {
    return `BLOCKED: Overriding core.hooksPath is not allowed with git ${command}. Git hooks must not be bypassed.`;
  }
  if (findGitBypassFlag(words, budget, index + 1, command)) {
    return `BLOCKED: --no-verify flag is not allowed with git ${command}. Git hooks must not be bypassed.`;
  }
  return null;
}
function assignmentValues(
  prior: string | undefined,
  operand: string,
  append: boolean,
  dynamic: boolean,
  budget: ScanBudget,
) {
  const base = prior === undefined ? '' : prior;
  budget.spend((append ? base.length : 0) + operand.length + 1);
  const values = new Set([append ? base + operand : operand]);
  if (dynamic) {
    if (prior !== undefined) values.add(prior);
    values.add(append ? base : '');
  }
  return [...values];
}
class UnsupportedEnvSplitEscape extends Error {}
class UnsupportedSedEscape extends Error {}
function validateEnvSplitEscapes(payload: string, budget: ScanBudget) {
  let quote = null;
  for (let index = 0; index < payload.length; index++) {
    budget.spend();
    const character = payload[index];
    if (
      character === '\\' &&
      (quote !== "'" ||
        payload[index + 1] === '\\' ||
        payload[index + 1] === "'")
    ) {
      throw new UnsupportedEnvSplitEscape();
    }
    if (character === "'" && quote !== '"') quote = quote === "'" ? null : "'";
    else if (character === '"' && quote !== "'")
      quote = quote === '"' ? null : '"';
  }
}
const ENV_VALUE_OPTIONS = new Set(['-u', '--unset', '-C', '--chdir']);
const ENV_FLAG_OPTIONS = new Set([
  '-i',
  '--ignore-environment',
  '-0',
  '--null',
]);
const SUDO_VALUE_OPTIONS = new Set([
  '-u',
  '--user',
  '-g',
  '--group',
  '-h',
  '--host',
  '-p',
  '--prompt',
  '-C',
  '-T',
  '-R',
  '-D',
]);
const SUDO_FLAG_OPTIONS = new Set(['-n', '-E', '-H', '-S', '-k', '-K', '-b']);
const SHELL_ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*\+?=/;
const GIT_ENV_NAME = /^GIT_CONFIG_(?:COUNT|PARAMETERS|(?:KEY|VALUE)_[0-9]+)$/;
function isEnvSplitFlag(flag: string) {
  return (
    flag === '-S' ||
    flag === '--split-string' ||
    flag.startsWith('--split-string=') ||
    flag.startsWith('-S')
  );
}
function hasAttachedOperand(flag: string, values: Set<string>) {
  return [...values].some((value) =>
    value.startsWith('--')
      ? flag.startsWith(`${value}=`)
      : flag.startsWith(value) && flag.length > value.length,
  );
}
function isLiteralWordList(scan: ReturnType<typeof scanShell>) {
  const command = scan.commands[0];
  return (
    scan.commands.length === 1 &&
    !command!.nested.length &&
    !command!.redirects.length &&
    !command!.words.some((word: { dynamic: any }) => word.dynamic)
  );
}
function executableWords(
  words: ShellWord[],
  budget: ScanBudget,
  inherited = new Map(),
  callerValues = inherited,
) {
  budget.spend(inherited.size + 1);
  const environments = [new Map(inherited)];
  const prefixAssignments = new Map();
  const dynamicAssignments = new Set();
  let local = true;
  let assignmentOnly = true;
  let i = 0;
  let assignments = true;
  let environmentAssignments = false;
  function result(values: any) {
    return {
      words: values,
      environments,
      prefixAssignments,
      local,
      assignmentOnly,
      dynamicAssignments,
    };
  }
  function suffix(start: number) {
    budget.spend(words.length - start);
    assignmentOnly = false;
    return result(words.slice(start));
  }
  function assignment(token: { value: any; dynamic: any }) {
    const { value, dynamic } = token;
    const equals = value.indexOf('=');
    const append = !environmentAssignments && value[equals - 1] === '+';
    const key = value.slice(0, append ? equals - 1 : equals);
    if (GIT_ENV_NAME.test(key)) {
      const operand = value.slice(equals + 1);
      const count = environments.length;
      budget.spend(count + 1);
      for (let n = 0; n < count; n++) {
        const environment = environments[n];
        const prior =
          prefixAssignments.has(key) && environment!.has(key)
            ? environment!.get(key)
            : callerValues.get(key);
        const values = assignmentValues(
          prior,
          operand,
          append,
          dynamic,
          budget,
        );
        for (const alternative of values.slice(1)) {
          budget.spend(environment!.size + 1);
          const variant = new Map(environment);
          variant.set(key, alternative);
          environments.push(variant);
        }
        environment!.set(key, values[0]);
      }
      if (!prefixAssignments.has(key)) prefixAssignments.set(key, []);
      prefixAssignments.get(key).push({ value: operand, append, dynamic });
      if (dynamic) dynamicAssignments.add(key);
    }
  }
  function resetEnvironment(name?: string) {
    budget.spend(environments.length + 1);
    for (const environment of environments) {
      if (name === undefined) environment.clear();
      else environment.delete(name);
    }
  }
  function commandBuiltin(token: { value: string }) {
    assignmentOnly = false;
    local &&= token.value === 'command';
    i++;
    while (words[i]?.value.startsWith('-')) {
      const flag = words[i++]!.value;
      budget.spend(flag.length + 1);
      if (flag === '--') break;
      if (/^-[pvV]+$/.test(flag) && /[vV]/.test(flag)) return result([]);
      if (!/^-p+$/.test(flag)) return suffix(i - 1);
    }
    assignments = false;
    return undefined;
  }
  function execBuiltin() {
    assignmentOnly = false;
    local = false;
    i++;
    while (words[i]?.value.startsWith('-')) {
      const flag = words[i++]!.value;
      budget.spend(flag.length + 1);
      if (flag === '--') break;
      if (/^-[cl]*a$/.test(flag)) i++;
      else if (!/^-([cl]*a.+|[cl]+)$/.test(flag)) return suffix(i - 1);
      if (flag.slice(1).split('a', 1)[0]!.includes('c')) resetEnvironment();
    }
    assignments = false;
    return undefined;
  }
  function envSplitString(flag: string) {
    const separated = flag === '-S' || flag === '--split-string';
    const payload = separated
      ? words[i + 1]?.value || ''
      : flag.slice(
          flag.startsWith('--split-string=') ? '--split-string='.length : 2,
        );
    budget.spend(payload.length + 1);
    validateEnvSplitEscapes(payload, budget);
    const scan = scanShell(payload, budget);
    if (!isLiteralWordList(scan)) return suffix(i - 1);
    budget.spend(2 * words.length + scan.commands[0]!.words.length);
    words = [
      ...words.slice(0, i),
      ...scan.commands[0]!.words,
      ...words.slice(i + (separated ? 2 : 1)),
    ];
    return undefined;
  }
  function envResetFlag(flag: string) {
    if (flag === '-i' || flag === '--ignore-environment') resetEnvironment();
    if (flag === '-u' || flag === '--unset')
      resetEnvironment(words[i + 1]?.value || '');
    else if (flag.startsWith('--unset='))
      resetEnvironment(flag.slice('--unset='.length) as unknown as undefined);
    else if (flag.startsWith('-u'))
      resetEnvironment(flag.slice(2) as unknown as undefined);
  }
  function envWrapper(name: string) {
    assignmentOnly = false;
    local = false;
    const env = name === 'env';
    const values = env ? ENV_VALUE_OPTIONS : SUDO_VALUE_OPTIONS;
    const flags = env ? ENV_FLAG_OPTIONS : SUDO_FLAG_OPTIONS;
    i++;
    while (words[i]?.value.startsWith('-')) {
      const flag = words[i]!.value;
      budget.spend(flag.length + 1);
      if (flag === '--') {
        i++;
        break;
      }
      if (env && isEnvSplitFlag(flag)) {
        const stop = envSplitString(flag);
        if (stop) return stop;
        continue;
      }
      if (env) envResetFlag(flag);
      if (values.has(flag)) i += 2;
      else if (flags.has(flag) || hasAttachedOperand(flag, values)) i++;
      else return suffix(i - 1);
    }
    assignments = true;
    environmentAssignments = true;
    return undefined;
  }
  while (i < words.length) {
    const token = words[i];
    budget.spend(token!.value.length + token!.raw!.length + 1);
    if (
      assignments &&
      SHELL_ASSIGNMENT.test(environmentAssignments ? token!.value : token!.raw!)
    ) {
      assignment(token!);
      i++;
      continue;
    }
    if (!token!.quoted && CONTROL_WORDS.has(token!.value)) {
      i++;
      continue;
    }
    const name = basename(token!.value);
    let stop;
    if (name === 'command') stop = commandBuiltin(token!);
    else if (name === 'exec') stop = execBuiltin();
    else if (name === 'env' || name === 'sudo' || name === 'doas')
      stop = envWrapper(name);
    else return suffix(i);
    if (stop) return stop;
  }
  return result([]);
}
const SHELL_LONG_FLAGS = [
  '--noprofile',
  '--norc',
  '--posix',
  '--restricted',
  '--verbose',
  '--login',
];
const OPAQUE_SHELL = { kind: 'opaque', stdin: true };
function classifyShellFlag(flag: string, shell: string) {
  if ((flag === 'o' || flag === 'O') && shell !== 'bash' && shell !== 'zsh')
    return 'opaque';
  if (flag === 'c') return 'code';
  if (flag === 's') return 'stdin';
  if (shell === 'zsh' && flag === 'o') return 'zshOption';
  if (shell === 'zsh' && (flag === 'O' || flag === 'b')) return 'opaque';
  if (flag === 'o' || flag === 'O') return 'operand';
  return 'abefhiklmnprtuvxBCEHPTD'.includes(flag) ? 'plain' : 'opaque';
}
function scanShellOptionCluster(
  option: string,
  words: ShellWord[],
  start: number,
  shell: any,
  budget: ScanBudget,
) {
  const cluster = { next: start + 1, code: false, stdin: false };
  for (let j = 1; j < option.length; j++) {
    budget.spend();
    const kind = classifyShellFlag(option[j]!, shell);
    if (kind === 'opaque') return null;
    if (kind === 'code') cluster.code = true;
    else if (kind === 'stdin') cluster.stdin = true;
    else if (kind === 'zshOption') {
      if (j + 1 === option.length && cluster.next < words.length)
        cluster.next++;
      return cluster;
    } else if (kind === 'operand' && cluster.next < words.length)
      cluster.next++;
  }
  return cluster;
}
function shellRole(words: ShellWord[], budget: ScanBudget, shell: any) {
  let i = 1;
  let stdin = false;
  let code = false;
  while (i < words.length) {
    const option = words[i]!.value;
    budget.spend(option.length + 1);
    if (option === '--' || option === '-') {
      i++;
      break;
    }
    if (!/^[+-]/.test(option)) break;
    if (option === '--rcfile' || option === '--init-file') {
      i += 2;
      continue;
    }
    if (option.startsWith('--')) {
      if (!SHELL_LONG_FLAGS.includes(option)) return { ...OPAQUE_SHELL };
      i++;
      continue;
    }
    const cluster = scanShellOptionCluster(option, words, i, shell, budget);
    if (!cluster) return { ...OPAQUE_SHELL };
    code ||= cluster.code;
    stdin ||= cluster.stdin;
    i = cluster.next;
  }
  if (code) return { kind: 'shell', code: words[i]?.value, stdin: false };
  return { kind: 'shell', stdin: stdin || i === words.length };
}
function skipSedAddress(script: string, i: number, budget: ScanBudget) {
  const n = script.length;
  function one(i: number) {
    if (i >= n) return -1;
    const c = script[i];
    if (c === '$') return i + 1;
    if (/[0-9]/.test(c!)) {
      let j = i;
      while (j < n && /[0-9]/.test(script[j]!)) {
        budget.spend();
        j++;
      }
      return j;
    }
    const delimChar = c === '/' ? '/' : c === '\\' ? script[i + 1] : null;
    if (delimChar) {
      let j = c === '/' ? i + 1 : i + 2;
      while (j < n) {
        budget.spend();
        if (script[j] === '\\') {
          j += 2;
          continue;
        }
        if (script[j] === delimChar) return j + 1;
        if (script[j] === '\n') return -1;
        j++;
      }
      return -1;
    }
    return -1;
  }
  const first = one(i);
  if (first === -1) return i;
  let j = first;
  if (script[j] === ',') {
    const second = one(j + 1);
    if (second === -1) return -1;
    j = second;
  }
  if (script[j] === '!') j++;
  return j;
}
function readSedDelimited(
  script: string,
  start: number,
  delim: any,
  budget: ScanBudget,
) {
  let j = start;
  while (j < script.length) {
    budget.spend();
    if (script[j] === '\\') {
      j += 2;
      continue;
    }
    if (script[j] === delim) return j;
    if (script[j] === '\n') return -1;
    j++;
  }
  return -1;
}
function parseSedSubstitution(
  script: string,
  i: number,
  budget: ScanBudget,
  transliterate = false,
) {
  const delim = script[i + 1];
  if (delim === undefined || /[a-zA-Z0-9\\\s]/.test(delim)) return null;
  const patternEnd = readSedDelimited(script, i + 2, delim, budget);
  if (patternEnd === -1) return null;
  const replacementEnd = readSedDelimited(
    script,
    patternEnd + 1,
    delim,
    budget,
  );
  if (replacementEnd === -1) return null;
  const replacement = script.slice(patternEnd + 1, replacementEnd);
  let j = replacementEnd + 1;
  if (transliterate) return { end: j, replacement: '', exec: false };
  let exec = false;
  while (j < script.length && /[0-9gGpPiImMe]/.test(script[j]!)) {
    budget.spend();
    if (script[j] === 'e') exec = true;
    j++;
  }
  if (script[j] === 'w') {
    while (j < script.length && script[j] !== '\n') {
      budget.spend();
      j++;
    }
  }
  return { end: j, replacement, exec };
}
function assertSedLiteral(text: string) {
  if (text.includes('\\')) throw new UnsupportedSedEscape();
}
function readSedExecute(script: string, i: number, budget: ScanBudget) {
  let j = i + 1;
  while (j < script.length && (script[j] === ' ' || script[j] === '\t')) {
    budget.spend();
    j++;
  }
  if (j < script.length && script[j] !== '\n' && script[j] !== ';') {
    let end = j;
    while (end < script.length && script[end] !== '\n') {
      budget.spend();
      end++;
    }
    const operand = script.slice(j, end);
    assertSedLiteral(operand);
    return { end, parts: [operand], stdinExec: true };
  }
  return { end: j, parts: [], stdinExec: true };
}
function readSedLineOperand(script: string, i: number, budget: ScanBudget) {
  let end = i + 1;
  while (end < script.length && script[end] !== '\n') {
    budget.spend();
    end++;
  }
  return { end, parts: [], stdinExec: false };
}
function readSedLabel(script: string, i: number, budget: ScanBudget) {
  let end = i + 1;
  while (end < script.length && script[end] !== ';' && script[end] !== '\n') {
    budget.spend();
    end++;
  }
  return { end, parts: [], stdinExec: false };
}
function readSedCommand(script: string, i: number, budget: ScanBudget) {
  const letter = script[i];
  if (letter === 's') {
    const sub = parseSedSubstitution(script, i, budget);
    if (!sub) return null;
    if (!sub.exec) return { end: sub.end, parts: [], stdinExec: false };
    assertSedLiteral(sub.replacement);
    return {
      end: sub.end,
      parts: sub.replacement ? [sub.replacement] : [],
      stdinExec: true,
    };
  }
  if (letter === 'y') {
    const sub = parseSedSubstitution(script, i, budget, true);
    return sub ? { end: sub.end, parts: [], stdinExec: false } : null;
  }
  if (letter === 'e') return readSedExecute(script, i, budget);
  if ('btT:'.includes(letter!)) return readSedLabel(script, i, budget);
  if ('acirwWqQ'.includes(letter!))
    return readSedLineOperand(script, i, budget);
  if ('dDgGhHlnNpPxFzv='.includes(letter!))
    return { end: i + 1, parts: [], stdinExec: false };
  return null;
}
function sedExecParts(script: string, budget: ScanBudget) {
  if (script.includes('\u0000')) return null;
  const parts = [];
  let stdinExec = false;
  let i = 0;
  while (i < script.length) {
    budget.spend();
    const c = script[i];
    if (
      c === ' ' ||
      c === '\t' ||
      c === '\n' ||
      c === ';' ||
      c === '{' ||
      c === '}'
    ) {
      i++;
      continue;
    }
    if (c === '#') {
      while (i < script.length && script[i] !== '\n') {
        budget.spend();
        i++;
      }
      continue;
    }
    if (c === '\\') return null;
    const addressed = skipSedAddress(script, i, budget);
    if (addressed === -1) return null;
    if (addressed >= script.length) break;
    const step = readSedCommand(script, addressed, budget);
    if (!step || step.end <= addressed) return null;
    parts.push(...step.parts);
    stdinExec ||= step.stdinExec;
    i = step.end;
  }
  return { parts, stdinExec };
}
function sedScriptParts(words: ShellWord[], budget: ScanBudget) {
  const scripts = [];
  const positionals = [];
  let i = 1;
  while (i < words.length) {
    const raw = words[i]!.value;
    budget.spend(raw.length + 1);
    if (raw === '--') {
      i++;
      while (i < words.length) {
        positionals.push(words[i]!.value);
        budget.spend(words[i]!.value.length + 1);
        i++;
      }
      break;
    }
    if (raw === '--expression') {
      if (!words[i + 1]) return null;
      scripts.push(words[i + 1]!.value);
      i += 2;
      continue;
    }
    if (raw.startsWith('--expression=')) {
      scripts.push(raw.slice('--expression='.length));
      i++;
      continue;
    }
    if (raw.startsWith('--')) {
      if (
        [
          '--quiet',
          '--silent',
          '--null-data',
          '--zero-terminated',
          '--posix',
          '--regexp-extended',
          '--sandbox',
          '--separate',
          '--unbuffered',
          '--follow-symlinks',
        ].includes(raw)
      ) {
        i++;
        continue;
      }
      return null;
    }
    if (raw.startsWith('-') && raw.length > 1) {
      if (raw === '-e') {
        if (!words[i + 1]) return null;
        scripts.push(words[i + 1]!.value);
        i += 2;
        continue;
      }
      if (raw === '-f') return null;
      if (/^-l[0-9]+$/.test(raw)) {
        i++;
        continue;
      }
      if (/^-[nsEruzb]+$/.test(raw)) {
        i++;
        continue;
      }
      return null;
    }
    positionals.push(raw);
    i++;
  }
  if (!scripts.length) {
    if (!positionals.length) return null;
    scripts.push(positionals[0]);
  }
  return scripts;
}
function isLiteralNodeScript(words: ShellWord[], name: string) {
  return (
    (name === 'node' || name === 'node.exe') &&
    !words[0]!.dynamic &&
    words[1] &&
    !words[1].dynamic &&
    words[1].value !== '' &&
    words[1].value !== '-' &&
    !words[1].value.startsWith('-')
  );
}
function commandRole(words: ShellWord[], budget: ScanBudget) {
  if (!words.length) return { kind: 'data' };
  budget.spend(words[0]!.value.length + 1);
  const name = basename(words[0]!.value);
  if (isGitExecutable(words[0]!.value)) return { kind: 'git' };
  if (SHELLS.has(name!)) return shellRole(words, budget, name);
  if (name === 'eval') {
    for (const word of words) budget.spend(word.value.length + 3);
    return {
      kind: 'shell',
      code: words
        .slice(words[1]?.value === '--' ? 2 : 1)
        .map((word: { value: any }) => word.value)
        .join(' '),
      stdin: false,
    };
  }
  if (name === 'sed') {
    const scripts = sedScriptParts(words, budget);
    if (!scripts) return { kind: 'opaque', stdin: true };
    const parts = [];
    let stdinExec = false;
    for (const script of scripts) {
      const parsed = sedExecParts(script!, budget);
      if (!parsed) return { kind: 'opaque', stdin: true };
      parts.push(...parsed.parts);
      stdinExec ||= parsed.stdinExec;
    }
    if (parts.length || stdinExec)
      return { kind: 'sedExec', stdin: true, parts };
    return { kind: 'data' };
  }
  if (DATA_COMMANDS.has(name!) || isLiteralNodeScript(words, name!))
    return { kind: 'data' };
  return { kind: 'opaque', stdin: true };
}
const TO_READER = new Map([
  ['1', 'out'],
  ['2', 'away'],
]);
function reaches(target: unknown, downstream: boolean) {
  return (
    target === 'out' ||
    target === 'unknown' ||
    (target === 'next' && downstream)
  );
}
function fileTarget(path: string, fds: Map<string, string>) {
  const fd =
    { '/dev/stdout': '1', '/dev/stderr': '2' }[path] ??
    path.match(/^\/(?:dev\/fd|proc\/self\/fd)\/(\d+)$/)?.[1];
  return fd === undefined ? 'away' : (fds.get(fd) ?? 'away');
}
function redirectedFds(
  fds: Map<string, string>,
  redirects: any,
  budget: ScanBudget,
) {
  const result = new Map(fds);
  for (const redirect of redirects) {
    budget.spend();
    applyRedirect(result, redirect);
  }
  return result;
}
function copyDescriptor(
  fds: Map<string, string>,
  fd: any,
  source: string | undefined,
  move: boolean,
) {
  const target = fds.get(source!) ?? 'away';
  if (move && source !== fd) fds.set(source!, 'away');
  fds.set(fd, target);
}
function applyRedirect(
  fds: Map<string, string>,
  redirect: { fd?: any; operator?: any; word?: any },
) {
  const { operator, word } = redirect;
  const copies =
    operator === '>&' || (operator === '<&' && redirect.fd !== null);
  if (operator !== '>' && operator !== '>>' && !copies) return;
  const fd = redirect.fd ?? '1';
  const target = word?.value ?? '';
  const copied = copies ? /^(\d+)(-?)$/.exec(target) : null;
  if (!word || word.dynamic) {
    fds.set(fd, 'unknown');
  } else if (copies && target === '-') {
    fds.set(fd, 'away');
  } else if (copied) {
    copyDescriptor(fds, fd, copied[1], copied[2] === '-');
  } else if (operator === '<&') {
    fds.set(fd, 'unknown');
  } else {
    const file = fileTarget(target, fds);
    fds.set(fd, file);
    if (operator === '>&' && redirect.fd === null) fds.set('2', file);
  }
}
const IGNORES_STDIN = new Set(['echo', 'printf', ':', 'true', 'false']);
function groupSources(
  scope: { body: any },
  budget: ScanBudget,
  fds: Map<string, string>,
): PipelineSource[] {
  const written = [];
  let groupFds = fds;
  for (const inner of scanShell(scope.body, budget).commands) {
    if (
      inner.words.length === 1 &&
      inner.words[0]!.value === 'exec' &&
      !inner.pipeFrom &&
      !inner.pipeTo
    ) {
      const redirected = redirectedFds(groupFds, inner.redirects, budget);
      groupFds = new Map(groupFds);
      for (const [fd, target] of redirected) {
        if (reaches(target, false) && !reaches(groupFds.get(fd), false))
          groupFds.set(fd, target);
      }
      continue;
    }
    if (!inner.pipeTo)
      written.push(...pipelineSources(inner, budget, groupFds));
  }
  if (written.length > 1)
    written.push({
      text: written.map((source) => source.text).join(''),
      opaque: written.some((source) => source.opaque),
    });
  return written;
}
const PRINTF_SPACE_ESCAPES: Record<string, any> = {
  n: '\n',
  t: '\t',
  r: '\r',
  v: '\v',
  f: '\f',
  '\\': '\\',
};
function decodeSpaceEscapes(text: string) {
  return text.replace(
    /\\([ntrvf\\])/g,
    (escape: any, c: string) => PRINTF_SPACE_ESCAPES[c],
  );
}
function echoText(words: ShellWord[]) {
  let first = 1;
  while (first < words.length && /^-[neE]+$/.test(words[first]!.value)) first++;
  const text = words
    .slice(first)
    .map((word: { value: any }) => word.value)
    .join(' ');
  return words
    .slice(1, first)
    .some((word: { value: string | string[] }) => word.value.includes('n'))
    ? text
    : `${text}\n`;
}
function printfText(words: ShellWord[], budget: ScanBudget) {
  let index = 1;
  if (words[index]?.value === '--') index++;
  const format = words[index]?.value ?? '';
  const args = words.slice(index + 1).map((word: { value: any }) => word.value);
  const pieces = format.split(/(%.)/);
  const conversions = pieces.filter((piece: any, i: number) => i % 2 === 1);
  if (
    conversions.some(
      (conversion: string) => !['%s', '%b', '%c', '%%'].includes(conversion),
    )
  )
    return null;
  const consumes = conversions.some(
    (conversion: string) => conversion !== '%%',
  );
  let output = '';
  let next = 0;
  do {
    pieces.forEach((piece: string, i: number) => {
      let text;
      if (i % 2 === 0) text = decodeSpaceEscapes(piece);
      else if (piece === '%%') text = '%';
      else {
        const arg = args[next++] ?? '';
        text =
          piece === '%c'
            ? arg.slice(0, 1)
            : piece === '%b'
              ? decodeSpaceEscapes(arg)
              : arg;
      }
      budget.spend(text.length + 1);
      output += text;
    });
  } while (consumes && next < args.length);
  return output;
}
function groupContext(stageFds: any, downstream: any) {
  const fds = new Map();
  for (const [fd, target] of stageFds) {
    if (!reaches(target, downstream)) fds.set(fd, 'away');
    else fds.set(fd, target === 'unknown' ? 'unknown' : 'out');
  }
  return fds;
}
function opaqueSource(words: ShellWord[], budget: ScanBudget) {
  const text = words.map((word: { value: any }) => word.value).join(' ');
  budget.spend(2 * text.length + 1);
  return { text: text.replace(/[^\w$=.+-]/g, ' '), opaque: true };
}
function literalText(name: string, words: ShellWord[], budget: ScanBudget) {
  if (name === 'echo') return echoText(words);
  if (name === 'printf' && words[1]?.value !== '-v')
    return printfText(words, budget);
  return undefined;
}
function hereSources(redirects: any) {
  const sources = [];
  for (const redirect of redirects) {
    if (redirect.operator === '<<<')
      sources.push({ text: redirect.word.value });
    else if (redirect.operator === '<<' || redirect.operator === '<<-')
      sources.push({ text: redirect.body });
  }
  return sources;
}
function stageSources(
  current: ShellCommand,
  budget: ScanBudget,
  stageFds: Map<unknown, unknown>,
  downstream: boolean,
): { sources: PipelineSource[]; downstream: boolean } {
  const sources = [];
  const stdoutReaches = reaches(stageFds.get('1'), downstream);
  if (current.closedScope)
    sources.push(
      ...groupSources(
        current.closedScope as unknown as { body: any },
        budget,
        groupContext(stageFds, downstream),
      ),
    );
  budget.spend(current.words.length + 1);
  const { words } = executableWords(current.words, budget);
  for (const word of words)
    budget.spend((word as Record<string, any>).value.length + 3);
  const name = basename(words[0]?.value || '');
  const literal = literalText(name!, words, budget);
  if (stdoutReaches && typeof literal === 'string')
    sources.push({ text: literal });
  const unmodeled = !DATA_COMMANDS.has(name!) || literal === null;
  if (unmodeled && (stdoutReaches || reaches(stageFds.get('2'), downstream)))
    sources.push(opaqueSource(words, budget));
  const forwards = stdoutReaches && !IGNORES_STDIN.has(name!);
  if (forwards) sources.push(...hereSources(current.redirects));
  const ownStdin = current.redirects.some(
    (redirect: { operator: string; fd?: string | null }) =>
      redirect.operator.startsWith('<') && (redirect.fd ?? '0') === '0',
  );
  return { sources, downstream: forwards && !ownStdin };
}
function pipelineSources(
  command: ShellCommand,
  budget: ScanBudget,
  fds = TO_READER,
): PipelineSource[] {
  const sources = [];
  let downstream = true;
  for (
    let current: ShellCommand | null = command;
    current;
    current = current.pipeFrom
  ) {
    const stageFds = redirectedFds(
      current === command ? fds : new Map([...fds, ['1', 'next']]),
      current.redirects,
      budget,
    );
    const stage = stageSources(current, budget, stageFds, downstream);
    sources.push(...stage.sources);
    downstream = stage.downstream;
  }
  return sources;
}
const DECLARATIONS = new Set([
  'export',
  'declare',
  'typeset',
  'readonly',
  'unset',
]);
function shellState(environment: Map<string, any>, budget: ScanBudget) {
  budget.spend(2 * environment!.size + 1);
  return {
    variables: new Map(environment),
    exported: new Set(environment!.keys()),
    readonly: new Set(),
  };
}
function copyShellState(state: ShellState, budget: ScanBudget) {
  budget.spend(
    state.variables!.size + state.exported!.size + state.readonly!.size + 1,
  );
  return {
    variables: new Map(state.variables),
    exported: new Set(state.exported),
    readonly: new Set(state.readonly),
  };
}
function copyShellContext(context: { states: any[] }, budget: ScanBudget) {
  budget.spend(context.states.length + 1);
  return {
    states: context.states.map((state: ShellState) =>
      copyShellState(state, budget),
    ),
  };
}
function exportedEnvironment(state: ShellState, budget: ScanBudget) {
  const environment = new Map();
  budget.spend(state.exported.size + 1);
  for (const name of state.exported) {
    if (state.variables.has(name))
      environment.set(name, state.variables.get(name));
  }
  return environment;
}
function updateShellState(
  state: ShellState,
  normalized: {
    words: any;
    environments?: Map<any, any>[];
    prefixAssignments: any;
    local: any;
    assignmentOnly: any;
    dynamicAssignments: any;
  },
  budget: ScanBudget,
) {
  const {
    words,
    prefixAssignments,
    local,
    assignmentOnly,
    dynamicAssignments,
  } = normalized;
  const states = [state];
  const result = (handled: boolean, changed: boolean, uncertain = false) => ({
    handled,
    changed,
    uncertain,
    states,
  });
  if (!local) return result(false, false);
  function assign(name: unknown, value: any, dynamic = false, append = false) {
    const count = states.length;
    budget.spend(count + 1);
    for (let n = 0; n < count; n++) {
      const current = states[n];
      if (current!.readonly.has(name as unknown as string)) continue;
      const values = assignmentValues(
        current!.variables.get(name as unknown as string),
        value,
        append,
        dynamic,
        budget,
      );
      for (const alternative of values.slice(1)) {
        const variant = copyShellState(current!, budget);
        variant.variables.set(name as unknown as string, alternative);
        states.push(variant);
      }
      current!.variables.set(name as unknown as string, values[0]);
    }
  }
  function assignPrefixes() {
    budget.spend(prefixAssignments.size + 1);
    for (const [key, operations] of prefixAssignments) {
      budget.spend(operations.length + 1);
      for (const operation of operations)
        assign(key, operation.value, operation.dynamic, operation.append);
    }
  }
  if (assignmentOnly) {
    assignPrefixes();
    return result(
      true,
      prefixAssignments.size > 0,
      dynamicAssignments.size > 0,
    );
  }
  const name = words[0]?.value;
  if (!DECLARATIONS.has(name)) return result(false, false);
  const declaration = parseDeclarationFlags(
    name,
    words,
    budget,
    dynamicAssignments.size > 0,
  );
  if (declaration.passive && !declaration.uncertain) return result(true, false);
  let changed = prefixAssignments.size > 0;
  assignPrefixes();
  for (let i = declaration.index; i < words.length; i++) {
    const value = words[i].value;
    budget.spend(2 * value.length + 1);
    const equals = value.indexOf('=');
    const append = equals > 0 && value[equals - 1] === '+';
    const key =
      equals < 0 ? value : value.slice(0, append ? equals - 1 : equals);
    if (!GIT_ENV_NAME.test(key)) continue;
    changed = true;
    if (name !== 'unset' && equals >= 0)
      assign(key, value.slice(equals + 1), words[i].dynamic, append);
    budget.spend(states.length + 1);
    for (const current of states)
      applyDeclaration(current, key, equals, declaration);
  }
  return result(true, changed, declaration.uncertain);
}
function applyDeclarationFlag(
  declaration: {
    name?: any;
    exported?: any;
    readonly?: any;
    passive?: any;
    uncertain?: any;
    index?: number;
  },
  flag: string,
) {
  const { name } = declaration;
  if (name === 'export' && /^-[npf]+$/.test(flag)) {
    if (flag.includes('n')) declaration.exported = false;
    declaration.passive ||= flag.includes('f');
    return;
  }
  if (
    (name === 'declare' || name === 'typeset') &&
    /^[+-][xrgpf]+$/.test(flag)
  ) {
    if (flag.includes('x')) declaration.exported = flag[0] === '-';
    if (flag[0] === '-' && flag.includes('r')) declaration.readonly = true;
    declaration.passive ||= /[pf]/.test(flag);
    return;
  }
  if (name === 'readonly' && /^-[pf]+$/.test(flag)) {
    declaration.passive ||= flag.includes('f');
    return;
  }
  if (name === 'unset' && /^-[vf]+$/.test(flag)) {
    declaration.passive ||= flag.includes('f');
    return;
  }
  declaration.uncertain = true;
}
function parseDeclarationFlags(
  name: string,
  words: ShellWord[],
  budget: ScanBudget,
  uncertain: boolean,
) {
  const declaration = {
    name,
    exported: name === 'export' ? true : null,
    readonly: name === 'readonly',
    passive: false,
    uncertain,
    index: 1,
  };
  for (; declaration.index < words.length; declaration.index++) {
    const flag = words[declaration.index]!.value;
    budget.spend(flag.length + 1);
    if (flag === '--') {
      declaration.index++;
      break;
    }
    if (!/^[+-]/.test(flag)) break;
    applyDeclarationFlag(declaration, flag);
  }
  return declaration;
}
function applyDeclaration(
  current: ShellState,
  key: any,
  equals: number,
  declaration: {
    name: any;
    exported: any;
    readonly: any;
    passive?: boolean;
    uncertain: any;
    index?: number;
  },
) {
  const { name, exported, readonly, uncertain } = declaration;
  if (name === 'unset') {
    if (equals < 0 && !current.readonly.has(key)) {
      current.variables.delete(key);
      current.exported.delete(key);
    }
    return;
  }
  if (exported === true || uncertain) current.exported.add(key);
  else if (exported === false) current.exported.delete(key);
  if (readonly || uncertain) current.readonly.add(key);
}
function checkCommand(input: string) {
  const budget = createBudget(input.length);
  const pending = [
    {
      text: input,
      opaque: false,
      context: { states: [shellState(new Map(), budget)] },
    },
  ];
  function enqueue(
    text: string,
    opaque = false,
    context = { states: [shellState(new Map(), budget)] },
  ) {
    if (!text) return;
    budget.spend(text.length + 1);
    pending.push({ text, opaque, context });
  }
  function inspectOpaque(
    words: ShellWord[],
    text: any,
    environment: Map<string, any>,
  ) {
    for (let index = 0; index < words.length; index++) {
      const word = words[index];
      budget.spend(word!.value.length + 1);
      if (isGitExecutable(word!.value)) {
        const reason = checkGitWords(words, budget, index, environment);
        if (reason) return reason;
      }
      if (
        word!.value !== text &&
        /git/i.test(word!.value) &&
        /[\s'"()]/.test(word!.value)
      )
        enqueue(word!.value, true, {
          states: [shellState(environment, budget)],
        });
    }
    return null;
  }
  function expandText(
    task:
      | {
          text: any;
          opaque: boolean;
          context: {
            states: {
              variables: Map<unknown, unknown>;
              exported: Set<unknown>;
              readonly: Set<unknown>;
            }[];
          };
        }
      | undefined,
  ) {
    const scan = scanShell(task!.text, budget);
    const contexts = new Map([[scan.rootScope, task!.context]]);
    budget.spend(scan.commands.length + 1);
    for (let i = scan.commands.length - 1; i >= 0; i--)
      pending.push({
        ...task,
        command: scan.commands[i],
        contexts,
      } as unknown as {
        text: string;
        opaque: boolean;
        context: {
          states: {
            variables: Map<string, any>;
            exported: Set<string>;
            readonly: Set<unknown>;
          }[];
        };
      });
  }
  function exitScope(
    command: { scopeExit: any },
    contexts: { get: (arg0: any) => any },
  ) {
    const closing = command.scopeExit;
    const exited = contexts.get(closing);
    const enclosing = contexts.get(closing.parent);
    if (closing.pipelineLast && exited && enclosing) {
      budget.spend(exited.states.length + 1);
      enclosing.states.push(...exited.states);
    }
  }
  function resolveScope(
    command: { scope: any },
    contexts: {
      has: (arg0: any) => any;
      get: (arg0: any) => any;
      set: (arg0: any, arg1: any) => void;
    },
  ) {
    const missing = [];
    for (
      let scope = command.scope;
      !contexts.has(scope);
      scope = scope.parent
    ) {
      budget.spend();
      missing.push(scope);
    }
    while (missing.length) {
      const scope = missing.pop();
      const parent = contexts.get(scope.parent);
      contexts.set(
        scope,
        scope.isolated ? copyShellContext(parent, budget) : parent,
      );
    }
    return contexts.get(command.scope);
  }
  function isConditional(scope: any) {
    let conditional = false;
    for (let current = scope; current; current = current.parent) {
      budget.spend();
      conditional ||= current.conditional;
    }
    return conditional;
  }
  function collectStdinSources(
    frame: {
      command: { redirects: any; pipeFrom: any };
      childEnvironments: { code: any; opaque: any; environment: any }[];
    },
    role: { kind: string },
    environment: Map<string, any>,
  ) {
    const opaque = role.kind === 'opaque';
    for (const redirect of frame.command.redirects) {
      if (redirect.operator === '<<<')
        frame.childEnvironments.push({
          code: redirect.word.value,
          opaque,
          environment,
        });
      else if (redirect.operator === '<<' || redirect.operator === '<<-')
        frame.childEnvironments.push({
          code: redirect.body,
          opaque,
          environment,
        });
    }
    if (frame.command.pipeFrom) {
      for (const source of pipelineSources(frame.command.pipeFrom, budget))
        frame.childEnvironments.push({
          code: source.text,
          opaque: source.opaque || opaque,
          environment,
        });
    }
  }
  function inspectEnvironment(
    frame: {
      sameShellCode?: any;
      childEnvironments?: any;
      task?: any;
      command?: any;
    },
    role: (
      | { kind: string; stdin: boolean; code?: never }
      | { kind: string; code: any; stdin: boolean }
      | { kind: string; stdin?: never; parts?: never }
      | { kind: string; stdin: boolean; parts: any[] }
    ) & { code?: any; parts?: any },
    normalized: {
      words?: any;
      environments?: Map<any, any>[];
      prefixAssignments?: Map<any, any>;
      local?: any;
      assignmentOnly?: boolean;
      dynamicAssignments?: Set<unknown>;
    },
    environment: Map<string, any>,
  ) {
    const { task, command } = frame;
    const { words } = normalized;
    const reason =
      task.opaque || role.kind === 'opaque'
        ? inspectOpaque(command.words, task.text, environment)
        : role.kind === 'git'
          ? checkGitWords(words, budget, 0, environment)
          : null;
    if (reason) return reason;
    if (role.code) {
      if (normalized.local && words[0]?.value === 'eval')
        frame.sameShellCode = role.code;
      else
        frame.childEnvironments.push({
          code: role.code,
          opaque: false,
          environment,
        });
    }
    if (role.kind === 'sedExec') {
      for (const part of role.parts) {
        budget.spend(part.length + 1);
        frame.childEnvironments.push({
          code: part,
          opaque: false,
          environment,
        });
      }
    }
    if (role.stdin)
      collectStdinSources(
        frame as unknown as {
          command: { redirects: any; pipeFrom: any };
          childEnvironments: { code: any; opaque: any; environment: any }[];
        },
        role,
        environment,
      );
    return null;
  }
  function inspectState(
    frame: {
      task?: any;
      command?: any;
      context?: any;
      parent?: any;
      conditional?: any;
      alternatives?: any;
      childEnvironments?: never[];
      sameShellCode?: null;
      changed?: any;
    },
    state: ShellState,
  ) {
    const { command, conditional } = frame;
    const normalized = executableWords(
      command.words,
      budget,
      exportedEnvironment(state, budget),
      state.variables,
    );
    const { words, environments } = normalized;
    const next = copyShellState(state, budget);
    const evalPrefix =
      normalized.local &&
      words[0]?.value === 'eval' &&
      normalized.prefixAssignments.size > 0;
    const mutation = updateShellState(
      next,
      evalPrefix ? { ...normalized, assignmentOnly: true } : normalized,
      budget,
    );
    if (evalPrefix) {
      frame.alternatives.push(state);
      budget.spend(
        mutation.states.length * (normalized.prefixAssignments.size + 1),
      );
      for (const variant of mutation.states)
        for (const name of normalized.prefixAssignments.keys())
          variant.exported.add(name);
    }
    budget.spend(mutation.states.length + 1);
    frame.alternatives.push(...mutation.states);
    if (mutation.changed && (conditional || mutation.uncertain))
      frame.alternatives.push(state);
    frame.changed ||= mutation.changed;
    if (mutation.handled && !evalPrefix) return null;
    const role = commandRole(words, budget);
    budget.spend(environments.length + 1);
    for (const environment of environments) {
      const reason = inspectEnvironment(frame, role, normalized, environment);
      if (reason) return reason;
    }
    return null;
  }
  function finishCommand(frame: {
    task?: any;
    command?: any;
    context?: any;
    parent?: any;
    conditional?: any;
    alternatives?: any;
    childEnvironments?: any;
    sameShellCode?: any;
    changed?: any;
  }) {
    const { command, context, parent, conditional, sameShellCode, changed } =
      frame;
    context.states = frame.alternatives;
    if (
      command.pipeFrom &&
      !command.pipeTo &&
      !command.background &&
      (changed || sameShellCode)
    )
      pending.push({ mergeInto: parent, context } as unknown as {
        text: string;
        opaque: boolean;
        context: {
          states: {
            variables: Map<string, any>;
            exported: Set<string>;
            readonly: Set<unknown>;
          }[];
        };
      });
    for (const child of frame.childEnvironments)
      enqueue(child.code, child.opaque, {
        states: [shellState(child.environment, budget)],
      });
    if (sameShellCode) {
      const evaluated = conditional
        ? copyShellContext(context, budget)
        : context;
      if (conditional)
        pending.push({ mergeInto: context, context: evaluated } as unknown as {
          text: string;
          opaque: boolean;
          context: {
            states: {
              variables: Map<string, any>;
              exported: Set<string>;
              readonly: Set<unknown>;
            }[];
          };
        });
      enqueue(sameShellCode, false, evaluated);
    }
  }
  function processCommand(
    task: (
      | {
          text: any;
          opaque: boolean;
          context: {
            states: {
              variables: Map<unknown, unknown>;
              exported: Set<unknown>;
              readonly: Set<unknown>;
            }[];
          };
        }
      | undefined
    ) & { commandContext?: any; nestedDone?: any },
  ) {
    const { command, contexts } = task as unknown as {
      command: ShellCommand;
      contexts: Map<any, any>;
    };
    if (command.scopeExit) {
      exitScope(command as Parameters<typeof exitScope>[0], contexts);
      return null;
    }
    const parent = resolveScope(command, contexts);
    const isolated = command.pipeFrom || command.pipeTo || command.background;
    const context =
      task!.commandContext ||
      (isolated ? copyShellContext(parent, budget) : parent);
    if (!task!.nestedDone && command.nested.length) {
      pending.push({
        ...task,
        nestedDone: true,
        commandContext: context,
      } as unknown as {
        text: string;
        opaque: boolean;
        context: {
          states: {
            variables: Map<string, any>;
            exported: Set<string>;
            readonly: Set<unknown>;
          }[];
        };
      });
      budget.spend(command.nested.length + 1);
      for (let i = command.nested.length - 1; i >= 0; i--)
        enqueue(command.nested[i]!, false, copyShellContext(context, budget));
      return null;
    }
    const frame = {
      task,
      command,
      context,
      parent,
      conditional: isConditional(command.scope),
      alternatives: [],
      childEnvironments: [],
      sameShellCode: null,
      changed: false,
    };
    budget.spend(context.states.length + 1);
    for (const state of context.states) {
      const reason = inspectState(frame, state);
      if (reason) return reason;
    }
    finishCommand(frame);
    return null;
  }
  try {
    while (pending.length) {
      const task = pending.pop()! as (typeof pending)[number] & {
        mergeInto?: any;
        command?: any;
        context?: any;
      };
      if (task!.mergeInto) {
        budget.spend(
          (
            task! as unknown as { mergeInto?: any; command?: any } & {
              context: any;
            }
          ).context.states.length + 1,
        );
        task!.mergeInto.states.push(
          ...(
            task! as unknown as { mergeInto?: any; command?: any } & {
              context: any;
            }
          ).context.states,
        );
        continue;
      }
      if (!task!.command) {
        expandText(
          task as unknown as
            | {
                text: any;
                opaque: boolean;
                context: {
                  states: {
                    variables: Map<unknown, unknown>;
                    exported: Set<unknown>;
                    readonly: Set<unknown>;
                  }[];
                };
              }
            | undefined,
        );
        continue;
      }
      const reason = processCommand(
        task as unknown as {
          text: any;
          opaque: boolean;
          context: {
            states: {
              variables: Map<unknown, unknown>;
              exported: Set<unknown>;
              readonly: Set<unknown>;
            }[];
          };
        } & { commandContext?: any; nestedDone?: any },
      );
      if (reason) return { blocked: true, reason };
    }
  } catch (error) {
    if (error instanceof UnsupportedEnvSplitEscape) {
      return {
        blocked: true,
        reason:
          'BLOCKED: Unsupported env split-string escape; hook-bypass safety could not be established.',
      };
    }
    if (error instanceof UnsupportedSedEscape) {
      return {
        blocked: true,
        reason:
          'BLOCKED: Unsupported sed script escape; hook-bypass safety could not be established.',
      };
    }
    if (!(error instanceof RangeError)) throw error;
    return {
      blocked: true,
      reason:
        'BLOCKED: Shell analysis work budget exceeded; hook-bypass safety could not be established.',
    };
  }
  return { blocked: false };
}
function extractCommand(rawInput: string) {
  const trimmed = rawInput.trim();
  if (!trimmed.startsWith('{')) {
    return trimmed;
  }
  try {
    const parsed = JSON.parse(trimmed);
    if (typeof parsed !== 'object' || parsed === null) {
      return trimmed;
    }
    const cmd = parsed.tool_input?.command;
    if (typeof cmd === 'string') {
      return cmd;
    }
    for (const key of ['command', 'cmd', 'input', 'shell', 'script']) {
      if (typeof parsed[key] === 'string') {
        return parsed[key];
      }
    }
    return trimmed;
  } catch {
    return trimmed;
  }
}
function run(rawInput: any) {
  const command = extractCommand(rawInput);
  const result = checkCommand(command);
  if (result.blocked) {
    return {
      exitCode: 2,
      stderr: result.reason,
    };
  }
  return { exitCode: 0 };
}
export { run };
if (import.meta.main) {
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (raw.length < MAX_STDIN) {
      const remaining = MAX_STDIN - raw.length;
      raw += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    const command = extractCommand(raw);
    const result = checkCommand(command);
    if (result.blocked) {
      process.stderr.write(result.reason + '\n');
      process.exit(2);
    }
    process.stdout.write(raw);
  });
}
