import { spawnSync, type SpawnSyncReturns } from 'node:child_process';
import path from 'node:path';
import fs from 'node:fs';
const MAX_STDIN = 1024 * 1024;
function getStagedFiles() {
  const result = spawnSync(
    'git',
    [
      '-c',
      'diff.relative=false',
      'diff',
      '--cached',
      '--name-only',
      '-z',
      '--diff-filter=ACMR',
    ],
    {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  );
  if (result.status !== 0) {
    return [];
  }
  return result.stdout.split('\0').filter((f: any) => f.length > 0);
}
function getStagedFileContent(filePath: any) {
  const result = spawnSync('git', ['show', `:${filePath}`], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    return null;
  }
  return result.stdout;
}
function toLintPaths(files: any[]) {
  const result = spawnSync('git', ['rev-parse', '--show-toplevel'], {
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  if (result.status !== 0) {
    return files;
  }
  const root = result.stdout.replace(/\r?\n$/, '');
  return files.map((file: string) => path.join(root, file));
}
function shouldCheckFile(filePath: string) {
  const checkableExtensions = [
    '.js',
    '.jsx',
    '.ts',
    '.tsx',
    '.py',
    '.go',
    '.rs',
  ];
  return checkableExtensions.some((ext) => filePath.endsWith(ext));
}
function isPlaceholderSecret(value: string | undefined) {
  const v = (value || '').trim();
  if (v.length === 0) return true;
  if (/^process\.env\.[A-Za-z0-9_]+$/.test(v)) return true;
  if (/^\$\{[^}]*\}$/.test(v)) return true;
  if (/^<[^<>]*>$/.test(v)) return true;
  if (
    /^(REPLACE_ME|CHANGE_?ME|YOUR[_-]?API[_-]?KEY|YOUR[_-]?KEY[_-]?HERE|API[_-]?KEY|SECRET|TOKEN|KEY|TODO|TBD|FIXME|XXX+)$/i.test(
      v,
    )
  )
    return true;
  return false;
}
function findFileIssues(filePath: string) {
  const issues: {
    type: string;
    message: string;
    line: number;
    severity: string;
  }[] = [];
  try {
    const content = getStagedFileContent(filePath);
    if (content === null || content === undefined) {
      return issues;
    }
    const lines = content.split('\n');
    lines.forEach((line: string, index: number) => {
      const lineNum = index + 1;
      if (
        line.includes('console.log') &&
        !line.trim().startsWith('//') &&
        !line.trim().startsWith('*') &&
        !line.trim().startsWith('#')
      ) {
        issues.push({
          type: 'console.log',
          message: `console.log found at line ${lineNum}`,
          line: lineNum,
          severity: 'warning',
        });
      }
      if (
        /\bdebugger\b/.test(line) &&
        !line.trim().startsWith('//') &&
        !line.trim().startsWith('#')
      ) {
        issues.push({
          type: 'debugger',
          message: `debugger statement at line ${lineNum}`,
          line: lineNum,
          severity: 'error',
        });
      }
      const todoMatch = line.match(/(?:\/\/|#)\s*(TODO|FIXME):?\s*(\S.*)/);
      if (todoMatch && !todoMatch[2]!.match(/#\d+|issue/i)) {
        issues.push({
          type: 'todo',
          message: `TODO/FIXME without issue reference at line ${lineNum}: "${todoMatch[2]!.trim()}"`,
          line: lineNum,
          severity: 'info',
        });
      }
      const secretPatterns = [
        { pattern: /sk-ant-[a-zA-Z0-9_-]{20,}/, name: 'Anthropic API key' },
        { pattern: /sk-[a-zA-Z0-9]{20,}/, name: 'OpenAI API key' },
        { pattern: /ghp_[a-zA-Z0-9]{36}/, name: 'GitHub PAT' },
        { pattern: /AKIA[A-Z0-9]{16}/, name: 'AWS Access Key' },
        {
          pattern: /api[_-]?key\s*[=:]\s*['"]([^'"]+)['"]/i,
          name: 'API key',
          valueGroup: 1,
        },
        {
          pattern:
            /api[_-]?key\s*[=:]\s*(?!['"])((?=[A-Za-z0-9_-]*\d)[A-Za-z0-9_-]{12,})/i,
          name: 'API key',
          valueGroup: 1,
        },
      ];
      for (const { pattern, name, valueGroup } of secretPatterns) {
        const secretMatch = line.match(pattern);
        if (
          secretMatch &&
          !(valueGroup && isPlaceholderSecret(secretMatch[valueGroup]))
        ) {
          issues.push({
            type: 'secret',
            message: `Potential ${name} exposed at line ${lineNum}`,
            line: lineNum,
            severity: 'error',
          });
        }
      }
    });
  } catch {}
  return issues;
}
function heredocBody(value: string) {
  const opener =
    /^\$\(\s*cat\s+<<(-?)\s*(['"]?)([A-Za-z_][\w.-]*)\2[ \t]*\r?\n/.exec(value);
  if (!opener) return null;
  const [, stripTabs, quote, delimiter] = opener;
  const raw = value.slice(opener[0].length).split('\n');
  const lines = raw.map((line: string) => line.replace(/\r$/, ''));
  let end = -1;
  const read = (joinLines: boolean) => {
    const body = [];
    let joined = '';
    let offset = opener[0].length;
    for (const [index, line] of lines.entries()) {
      offset += raw[index]!.length + 1;
      const text =
        joined + (stripTabs && !joined ? line.replace(/^\t+/, '') : line);
      if (joinLines && /(?:^|[^\\])(?:\\\\)*\\$/.test(text)) {
        joined = text.slice(0, -1);
        continue;
      }
      joined = '';
      if (text === delimiter) {
        if (end === -1) end = Math.min(offset, value.length);
        return body.join('\n');
      }
      body.push(text);
    }
    return null;
  };
  const expands = quote === '';
  const body = read(expands);
  return body === null
    ? null
    : { body, expands, bash32Body: expands ? null : read(true), end };
}
function subjectOf(message: string) {
  return (
    message.split('\n').find((line: string) => line.trim()) || ''
  ).trimEnd();
}
function hasHeredocExpansion(body: string | any[] | null) {
  for (let i = 0; i < body!.length; i++) {
    const ch = body![i];
    const next = body![i + 1] || '';
    if (ch === '\\' && next && '$`\\\n'.includes(next)) {
      i++;
      continue;
    }
    if (
      ch === '`' ||
      (ch === '$' &&
        next &&
        (/[A-Za-z0-9_]/.test(next) || '$@*#?!-({['.includes(next)))
    )
      return true;
  }
  return false;
}
function readHeredocMessage(
  value: string,
  heredoc: { body: any; expands: any; bash32Body: any; end: any },
) {
  if (heredoc.expands && hasHeredocExpansion(heredoc.body)) {
    return {
      issue: {
        type: 'unverifiable',
        message:
          'Cannot validate a commit message with unquoted here-document expansions',
        suggestion:
          'Quote the here-document delimiter to keep the message literal',
      },
    };
  }
  const after = /^[ \t\r\n]*\)((?:\\[\s\S]|[^"\\])*)"/.exec(
    value.slice(heredoc.end),
  );
  const continued =
    after &&
    after[1]!.replace(/\\([\s\S])/g, (escape, next) =>
      next === '\n' ? '' : escape,
    );
  if (!after || hasHeredocExpansion(continued)) {
    return {
      issue: {
        type: 'unverifiable',
        message:
          'Cannot validate a commit message that adds commands or expansions to its here-document',
        suggestion: 'Write the whole message inside the here-document',
      },
    };
  }
  const tail = after[1]!.replace(/\\([\n$`"\\])/g, (escape, next) =>
    next === '\n' ? '' : next,
  );
  const withTail = (body: string) =>
    tail ? body.replace(/\n+$/, '') + tail : body;
  const body = heredoc.expands
    ? heredoc.body.replace(/\\([$`\\])/g, '$1')
    : heredoc.body;
  const message = withTail(body);
  const bash32Message =
    heredoc.bash32Body === null ? null : withTail(heredoc.bash32Body);
  const note =
    bash32Message !== null && subjectOf(bash32Message) !== subjectOf(message)
      ? {
          type: 'shell-dependent',
          message:
            'Bash 3.2 joins a subject line that ends in a backslash with the next line, even with a quoted delimiter',
          suggestion: 'Do not end the subject line with a backslash',
        }
      : null;
  return { message, note };
}
function validateCommitMessage(command: string) {
  const messageMatch = command.match(
    /(?:-m|--message)[=\s]+(?:"((?:\\[\s\S]|[^"\\])*)"|'([^']*)'|([^"']+?)\s*$)/,
  );
  if (!messageMatch) return null;
  const value = command.slice(
    messageMatch.index! + messageMatch[0].indexOf('"') + 1,
  );
  const heredoc = messageMatch[1]?.startsWith('$(') ? heredocBody(value) : null;
  const fromHeredoc = heredoc && readHeredocMessage(value, heredoc);
  if (fromHeredoc?.issue) return { message: null, issues: [fromHeredoc.issue] };
  const doubleQuoted = messageMatch[1]?.replace(
    /\\([\n$`"\\])/g,
    (escape: any, next: string) => (next === '\n' ? '' : next),
  );
  const message =
    fromHeredoc?.message ?? doubleQuoted ?? messageMatch[2] ?? messageMatch[3];
  const subject = subjectOf(message!);
  const issues = [];
  if (fromHeredoc?.note) issues.push(fromHeredoc.note);
  const conventionalCommit =
    /^(feat|fix|docs|style|refactor|test|chore|build|ci|perf|revert)(\(.+\))?!?:\s*.+/;
  if (!conventionalCommit.test(subject)) {
    issues.push({
      type: 'format',
      message: 'Commit message does not follow conventional commit format',
      suggestion:
        'Use format: type(scope): description (e.g., "feat(auth): add login flow")',
    });
  }
  if (subject.length > 72) {
    issues.push({
      type: 'length',
      message: `Commit message too long (${subject.length} chars, max 72)`,
      suggestion: 'Keep the first line under 72 characters',
    });
  }
  if (conventionalCommit.test(subject)) {
    const afterColon = subject.split(':')[1];
    if (afterColon && /^[A-Z]/.test(afterColon.trim())) {
      issues.push({
        type: 'capitalization',
        message: 'Subject should start with lowercase after type',
        suggestion: 'Use lowercase for the first letter of the subject',
      });
    }
  }
  if (subject.endsWith('.')) {
    issues.push({
      type: 'punctuation',
      message: 'Commit message should not end with a period',
      suggestion: 'Remove the trailing period',
    });
  }
  return { message, issues };
}
function getPathEnv() {
  const pathKey =
    Object.keys(process.env).find((key) => key.toLowerCase() === 'path') ||
    'PATH';
  return process.env[pathKey] || '';
}
function isPathLike(command: string) {
  return (
    command.includes(path.sep) ||
    (process.platform === 'win32' && /[\\/]/.test(command))
  );
}
function getExecutableCandidates(command: string) {
  if (process.platform !== 'win32' || path.extname(command)) {
    return [command];
  }
  const pathExt = process.env.PATHEXT || '.COM;.EXE;.BAT;.CMD';
  return [
    command,
    ...pathExt
      .split(';')
      .filter(Boolean)
      .map((ext: any) => `${command}${ext.toLowerCase()}`),
  ];
}
function resolveCommand(command: string) {
  if (isPathLike(command)) {
    return (
      getExecutableCandidates(command).find((candidate) =>
        fs.existsSync(candidate),
      ) || null
    );
  }
  for (const dir of getPathEnv().split(path.delimiter).filter(Boolean)) {
    for (const candidate of getExecutableCandidates(path.join(dir, command))) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  return null;
}
const LINTER_TIMEOUT_MS = 30000;
const UNSAFE_CMD_TOKEN = /["\0\r\n]/;
const CMD_TOKEN_ENV_PREFIX = 'CLAUDE_LINTER_TOKEN_';
function validateCmdToken(value: any) {
  const token = String(value);
  if (UNSAFE_CMD_TOKEN.test(token)) {
    throw new Error(
      `Unsafe character in Windows linter argument: ${JSON.stringify(token)}`,
    );
  }
  return token;
}
function getLinterInvocation(
  command: string,
  args: any[],
  platform = process.platform,
) {
  const useCmd = platform === 'win32' && /\.(?:cmd|bat)$/i.test(command);
  if (useCmd) {
    const systemRoot = process.env.SystemRoot || 'C:\\Windows';
    const normalizedRoot = systemRoot.replace(/\\+$/, '');
    if (
      systemRoot.length > 248 ||
      !/^[A-Za-z]:\\[^\\/:*?"<>|\0\r\n]+(?:\\[^\\/:*?"<>|\0\r\n]+)*$/.test(
        normalizedRoot,
      )
    ) {
      throw new Error('Invalid SystemRoot for Windows linter invocation');
    }
    const commandInterpreter = path.win32.resolve(
      normalizedRoot,
      'System32',
      'cmd.exe',
    );
    const environment = { ...process.env };
    for (const name of Object.keys(environment)) {
      if (name.toUpperCase().startsWith(CMD_TOKEN_ENV_PREFIX)) {
        delete environment[name];
      }
    }
    const values = [command, ...args];
    for (let index = 0; index < values.length; index++) {
      environment[`${CMD_TOKEN_ENV_PREFIX}${index}`] = validateCmdToken(
        values[index],
      );
    }
    const tokenReferences = [];
    for (let index = 0; index < values.length; index++) {
      tokenReferences.push(`"%${CMD_TOKEN_ENV_PREFIX}${index}%"`);
    }
    const commandLine = tokenReferences.join(' ');
    return {
      command: commandInterpreter,
      args: ['/d', '/v:off', '/s', '/c', `"${commandLine}"`],
      options: {
        encoding: 'utf8',
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: LINTER_TIMEOUT_MS,
        shell: false,
        windowsVerbatimArguments: true,
        env: environment,
      },
    };
  }
  return {
    command,
    args,
    options: {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      timeout: LINTER_TIMEOUT_MS,
      shell: false,
    },
  };
}
function runLinterCommand(command: string, args: any[]) {
  try {
    const invocation = getLinterInvocation(command, args);
    return spawnSync(invocation.command, invocation.args, {
      ...invocation.options,
      shell: false,
    } as import('node:child_process').SpawnSyncOptionsWithStringEncoding);
  } catch (error) {
    return { status: null, stdout: '', stderr: '', error };
  }
}
function commandOutput(
  result:
    | SpawnSyncReturns<string>
    | { status: null; stdout: string; stderr: string; error: unknown },
) {
  return (
    result.stdout ||
    result.stderr ||
    (result.error as Error | undefined)?.message ||
    ''
  );
}
function golintSucceeded(
  result:
    | SpawnSyncReturns<string>
    | { status: null; stdout: string; stderr: string; error: unknown },
) {
  return (
    result.status === 0 &&
    !result.error &&
    (!result.stdout || result.stdout.trim() === '')
  );
}
function runLinter(files: any[]) {
  const jsFiles = files.filter((f: string) => /\.(js|jsx|ts|tsx)$/.test(f));
  const pyFiles = files.filter((f: string) => f.endsWith('.py'));
  const goFiles = files.filter((f: string) => f.endsWith('.go'));
  const results: Record<string, { success: boolean; output: string } | null> = {
    eslint: null,
    pylint: null,
    golint: null,
  };
  if (jsFiles.length > 0) {
    const eslintBin = process.platform === 'win32' ? 'eslint.cmd' : 'eslint';
    const eslintPath = path.join(
      process.cwd(),
      'node_modules',
      '.bin',
      eslintBin,
    );
    if (fs.existsSync(eslintPath)) {
      const result = runLinterCommand(eslintPath, jsFiles);
      results.eslint = {
        success: result.status === 0,
        output: commandOutput(result),
      };
    }
  }
  if (pyFiles.length > 0) {
    try {
      const pylintPath = resolveCommand('pylint');
      if (!pylintPath) {
        results.pylint = null;
      } else {
        const result = runLinterCommand(pylintPath, [
          '--output-format=text',
          ...pyFiles,
        ]);
        results.pylint = {
          success: result.status === 0,
          output: commandOutput(result),
        };
      }
    } catch {}
  }
  if (goFiles.length > 0) {
    try {
      const golintPath = resolveCommand('golint');
      if (!golintPath) {
        results.golint = null;
      } else {
        const result = runLinterCommand(golintPath, goFiles);
        results.golint = {
          success: golintSucceeded(result),
          output: commandOutput(result),
        };
      }
    } catch {}
  }
  return results;
}
function mayRunChildProcess(command: string) {
  return command.includes('git commit');
}
function evaluate(rawInput: string) {
  try {
    const input = JSON.parse(rawInput);
    const command = input.tool_input?.command || '';
    if (!mayRunChildProcess(command)) {
      return { output: rawInput, exitCode: 0 };
    }
    if (command.includes('--amend')) {
      return { output: rawInput, exitCode: 0 };
    }
    const stagedFiles = getStagedFiles();
    if (stagedFiles.length === 0) {
      console.error(
        '[Hook] No staged files found. Use "git add" to stage files first.',
      );
      return { output: rawInput, exitCode: 0 };
    }
    console.error(`[Hook] Checking ${stagedFiles.length} staged file(s)...`);
    const filesToCheck = stagedFiles.filter(shouldCheckFile);
    let totalIssues = 0;
    let errorCount = 0;
    let warningCount = 0;
    let infoCount = 0;
    for (const file of filesToCheck) {
      const fileIssues = findFileIssues(file);
      if (fileIssues.length > 0) {
        console.error(`\n[FILE] ${file}`);
        for (const issue of fileIssues) {
          const label =
            issue.severity === 'error'
              ? 'ERROR'
              : issue.severity === 'warning'
                ? 'WARNING'
                : 'INFO';
          console.error(`  ${label} Line ${issue.line}: ${issue.message}`);
          totalIssues++;
          if (issue.severity === 'error') errorCount++;
          if (issue.severity === 'warning') warningCount++;
          if (issue.severity === 'info') infoCount++;
        }
      }
    }
    const messageValidation = validateCommitMessage(command);
    if (messageValidation && messageValidation.issues.length > 0) {
      console.error('\nCommit Message Issues:');
      for (const issue of messageValidation.issues) {
        console.error(`  WARNING ${issue.message}`);
        if (issue.suggestion) {
          console.error(`     TIP ${issue.suggestion}`);
        }
        totalIssues++;
        warningCount++;
      }
    }
    const lintResults = runLinter(toLintPaths(filesToCheck));
    if (
      lintResults.eslint &&
      !(lintResults.eslint as Record<string, any>).success
    ) {
      console.error('\nESLint Issues:');
      console.error((lintResults.eslint as Record<string, any>).output);
      totalIssues++;
      errorCount++;
    }
    if (
      lintResults.pylint &&
      !(lintResults.pylint as Record<string, any>).success
    ) {
      console.error('\nPylint Issues:');
      console.error((lintResults.pylint as Record<string, any>).output);
      totalIssues++;
      errorCount++;
    }
    if (
      lintResults.golint &&
      !(lintResults.golint as Record<string, any>).success
    ) {
      console.error('\ngolint Issues:');
      console.error((lintResults.golint as Record<string, any>).output);
      totalIssues++;
      errorCount++;
    }
    if (totalIssues > 0) {
      console.error(
        `\nSummary: ${totalIssues} issue(s) found (${errorCount} error(s), ${warningCount} warning(s), ${infoCount} info)`,
      );
      if (errorCount > 0) {
        console.error(
          '\n[Hook] ERROR: Commit blocked due to critical issues. Fix them before committing.',
        );
        return { output: rawInput, exitCode: 2 };
      } else {
        console.error(
          '\n[Hook] WARNING: Warnings found. Consider fixing them, but commit is allowed.',
        );
        console.error(
          '[Hook] To bypass these checks, use: git commit --no-verify',
        );
      }
    } else {
      console.error('\n[Hook] PASS: All checks passed!');
    }
  } catch (error) {
    console.error(
      `[Hook] Error: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return { output: rawInput, exitCode: 0 };
}
function run(rawInput: any) {
  const result = evaluate(rawInput);
  return {
    stdout: result.output,
    exitCode: result.exitCode,
  };
}
if (import.meta.main) {
  let data = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (data.length < MAX_STDIN) {
      const remaining = MAX_STDIN - data.length;
      data += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    const result = evaluate(data);
    process.stdout.write(result.output);
    process.exit(result.exitCode);
  });
}
export {
  run,
  evaluate,
  mayRunChildProcess,
  validateCommitMessage,
  findFileIssues,
  isPlaceholderSecret,
  getLinterInvocation,
  golintSucceeded,
  runLinter,
};
