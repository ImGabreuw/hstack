import path from 'node:path';
import { splitShellSegments } from './shell-split.ts';
import {
  extractCommandSubstitutions,
  extractSubshellGroups,
} from './shell-substitution.ts';
const DEV_COMMAND_WORDS = new Set([
  'npm',
  'pnpm',
  'yarn',
  'bun',
  'npx',
  'tmux',
]);
const SKIPPABLE_PREFIX_WORDS = new Set([
  'env',
  'command',
  'builtin',
  'exec',
  'noglob',
  'sudo',
  'nohup',
]);
const PREFIX_OPTION_VALUE_WORDS: Record<string, any> = {
  env: new Set(['-u', '-C', '-S', '--unset', '--chdir', '--split-string']),
  sudo: new Set([
    '-u',
    '-g',
    '-h',
    '-p',
    '-r',
    '-t',
    '-C',
    '--user',
    '--group',
    '--host',
    '--prompt',
    '--role',
    '--type',
    '--close-from',
  ]),
};
function readToken(input: string, startIndex: number) {
  let index = startIndex;
  while (index < input.length && /\s/.test(input[index]!)) index += 1;
  if (index >= input.length) return null;
  let token = '';
  let quote = null;
  while (index < input.length) {
    const ch = input[index];
    if (quote) {
      if (ch === quote) {
        quote = null;
        index += 1;
        continue;
      }
      if (
        ch === '\\' &&
        quote === '"' &&
        index + 1 < input.length &&
        '$`"\\\n'.includes(input[index + 1]!)
      ) {
        token += input[index + 1];
        index += 2;
        continue;
      }
      token += ch;
      index += 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      index += 1;
      continue;
    }
    if (/\s/.test(ch!)) break;
    if (ch === '\\' && index + 1 < input.length) {
      token += input[index + 1];
      index += 2;
      continue;
    }
    token += ch;
    index += 1;
  }
  return { token, end: index };
}
function shouldSkipOptionValue(wrapper: string, optionToken: string) {
  if (!wrapper || !optionToken || optionToken.includes('=')) return false;
  const optionSet = PREFIX_OPTION_VALUE_WORDS[wrapper];
  return Boolean(optionSet && optionSet.has(optionToken));
}
function isOptionToken(token: string | undefined) {
  return token!.startsWith('-') && token!.length > 1;
}
function normalizeCommandWord(token: string) {
  if (!token) return '';
  const base = path.basename(token).toLowerCase();
  return base.replace(/\.(cmd|exe|bat)$/i, '');
}
function getLeadingCommand(segment: string) {
  let index = 0;
  let activeWrapper = null;
  let skipNextValue = false;
  while (index < segment.length) {
    const parsed = readToken(segment, index);
    if (!parsed) return null;
    index = parsed.end;
    const token = parsed.token;
    if (!token) continue;
    if (skipNextValue) {
      skipNextValue = false;
      continue;
    }
    if (token === '--') {
      activeWrapper = null;
      continue;
    }
    if (token === '{' || token === '}') continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=.*/.test(token)) continue;
    const normalizedToken = normalizeCommandWord(token);
    if (SKIPPABLE_PREFIX_WORDS.has(normalizedToken)) {
      activeWrapper = normalizedToken;
      continue;
    }
    if (activeWrapper && isOptionToken(token)) {
      if (shouldSkipOptionValue(activeWrapper, token)) {
        skipNextValue = true;
      }
      continue;
    }
    return { word: normalizedToken, end: index };
  }
  return null;
}
const TMUX_PANE_COMMANDS = new Set([
  'new-session',
  'new',
  'new-window',
  'neww',
  'split-window',
  'splitw',
  'respawn-pane',
  'respawnp',
  'respawn-window',
  'respawnw',
  'send-keys',
  'send',
]);
const TMUX_OPTION_VALUE_LETTERS = new Set(['f', 'L', 'S', 'T']);
const DEV_PATTERN =
  /\b(npm\s+run\s+dev|pnpm(?:\s+run)?\s+dev|yarn(?:\s+run)?\s+dev|bun(?:\s+run)?\s+dev)(?![\w-])/;
const DEV_SCRIPT_NAME = /^dev(?::|$)/;
const RUN_KEYWORDS = new Set(['run', 'run-script']);
const MANAGER_GRAMMARS: Record<string, any> = {
  npm: { requiresRun: true, values: new Set(), optionalValues: new Set() },
  pnpm: {
    requiresRun: false,
    values: new Set([
      '-C',
      '--dir',
      '-F',
      '--filter',
      '--filter-prod',
      '--test-pattern',
      '--changed-files-ignore-pattern',
      '--loglevel',
      '--reporter',
      '--store-dir',
      '--virtual-store-dir',
      '--modules-dir',
      '--lockfile-dir',
      '--registry',
      '--workspace-concurrency',
    ]),
    optionalValues: new Set(),
  },
  yarn: {
    requiresRun: false,
    values: new Set([
      '--cwd',
      '--modules-folder',
      '--cache-folder',
      '--preferred-cache-folder',
      '--global-folder',
      '--link-folder',
      '--mutex',
      '--network-timeout',
      '--network-concurrency',
      '--child-concurrency',
      '--registry',
      '--use-yarnrc',
    ]),
    optionalValues: new Set(),
  },
  bun: {
    requiresRun: false,
    values: new Set([
      '--cwd',
      '--env-file',
      '-F',
      '--filter',
      '-r',
      '--preload',
      '-d',
      '--define',
      '-l',
      '--loader',
      '--tsconfig-override',
      '--main-fields',
      '--shell',
      '--elide-lines',
      '--install',
      '--conditions',
      '--drop',
      '--feature',
    ]),
    optionalValues: new Set([
      '-c',
      '--config',
      '--inspect',
      '--inspect-wait',
      '--inspect-brk',
    ]),
  },
};
function runsDevScript(segment: any, start: number, manager: string) {
  const grammar = MANAGER_GRAMMARS[manager];
  let index = start;
  let seenRunKeyword = false;
  let skipNextValue = false;
  let optionalValuePending = false;
  for (
    let parsed = readToken(segment, index);
    parsed;
    parsed = readToken(segment, index)
  ) {
    index = parsed.end;
    const token = parsed.token;
    if (!token) continue;
    if (skipNextValue) {
      skipNextValue = false;
      continue;
    }
    if (token === '--') return false;
    if (isOptionToken(token)) {
      optionalValuePending = false;
      if (!seenRunKeyword && grammar.values.has(token)) skipNextValue = true;
      else if (!seenRunKeyword && grammar.optionalValues.has(token))
        optionalValuePending = true;
      continue;
    }
    if (!seenRunKeyword && RUN_KEYWORDS.has(token.toLowerCase())) {
      seenRunKeyword = true;
      optionalValuePending = false;
      continue;
    }
    if (seenRunKeyword || !grammar.requiresRun) {
      if (DEV_SCRIPT_NAME.test(token)) return true;
      if (optionalValuePending) {
        optionalValuePending = false;
        continue;
      }
      return false;
    }
  }
  return false;
}
function tmuxRunsDevOutsidePane(segment: string, index: number) {
  const tokens = [];
  for (
    let parsed = readToken(segment, index);
    parsed;
    parsed = readToken(segment, parsed.end)
  ) {
    if (parsed.token) tokens.push(parsed.token);
  }
  const runsDev = (words: any[]) =>
    DEV_PATTERN.test(words.join(' ')) || words.some(isDevServerCommand);
  const segmentRunsDev = DEV_PATTERN.test(segment) || runsDev(tokens);
  let next = 0;
  for (; next < tokens.length && isOptionToken(tokens[next]); next++) {
    const letters = tokens[next]!.slice(1);
    for (let i = 0; i < letters.length; i++) {
      if (letters[i] === 'c') return segmentRunsDev;
      if (TMUX_OPTION_VALUE_LETTERS.has(letters[i]!)) {
        if (i === letters.length - 1) next++;
        break;
      }
    }
  }
  const commands: string[][] = [[]];
  for (const token of tokens.slice(next)) {
    const ends = token.endsWith(';') && !token.endsWith('\\;');
    const value = ends ? token.slice(0, -1) : token;
    if (value) commands[commands.length - 1]!.push(value);
    if (ends) commands.push([]);
  }
  const devCommands = commands.filter(
    (command) => command.length > 0 && runsDev(command.slice(1)),
  );
  if (devCommands.length === 0) return segmentRunsDev;
  return !devCommands.every((command) => TMUX_PANE_COMMANDS.has(command[0]!));
}
function collectCheckSegments(cmd: string) {
  const segments = [...splitShellSegments(cmd)];
  const queue = [cmd, ...segments];
  const seen = new Set();
  for (let head = 0; head < queue.length; head++) {
    const current = queue[head];
    if (seen.has(current)) continue;
    seen.add(current);
    for (const body of [
      ...extractCommandSubstitutions(current),
      ...extractSubshellGroups(current!),
    ]) {
      const bodySegments = splitShellSegments(body);
      queue.push(body);
      for (const segment of bodySegments) {
        segments.push(segment);
        queue.push(segment);
      }
    }
  }
  return segments;
}
function isDevServerSegment(segment: string) {
  const command = getLeadingCommand(segment);
  if (!command || !DEV_COMMAND_WORDS.has(command.word)) return false;
  if (command.word === 'tmux')
    return tmuxRunsDevOutsidePane(segment, command.end);
  if (Object.prototype.hasOwnProperty.call(MANAGER_GRAMMARS, command.word)) {
    return runsDevScript(segment, command.end, command.word);
  }
  return DEV_PATTERN.test(segment);
}
function isDevServerCommand(command: any) {
  return collectCheckSegments(String(command || '')).some(isDevServerSegment);
}
export { collectCheckSegments, isDevServerCommand, isDevServerSegment };
