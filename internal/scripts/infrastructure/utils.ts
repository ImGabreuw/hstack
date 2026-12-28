import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execSync, spawnSync } from 'node:child_process';
const isWindows = process.platform === 'win32';
const isMacOS = process.platform === 'darwin';
const isLinux = process.platform === 'linux';
const SESSION_DATA_DIR_NAME = 'session-data';
const LEGACY_SESSIONS_DIR_NAME = 'sessions';
import { resolveClaudeHome } from './claude-home.ts';
const WINDOWS_RESERVED_SESSION_IDS = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);
function getHomeDir() {
  const explicitHome = process.env.HOME || process.env.USERPROFILE;
  if (explicitHome && explicitHome.trim().length > 0) {
    return path.resolve(explicitHome);
  }
  return os.homedir();
}
function getAgentDataHome() {
  return resolveClaudeHome();
}
function getClaudeDir() {
  return getAgentDataHome();
}
function getSessionsDir() {
  return path.join(getClaudeDir(), SESSION_DATA_DIR_NAME);
}
function getLegacySessionsDir() {
  return path.join(getClaudeDir(), LEGACY_SESSIONS_DIR_NAME);
}
function getSessionSearchDirs() {
  return Array.from(new Set([getSessionsDir(), getLegacySessionsDir()]));
}
function getLearnedSkillsDir() {
  return path.join(getClaudeDir(), 'skills', 'learned');
}
function getTempDir() {
  return os.tmpdir();
}
function ensureDir(dirPath: fs.PathLike) {
  try {
    if (!fs.existsSync(dirPath)) {
      fs.mkdirSync(dirPath, { recursive: true });
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') {
      throw new Error(
        `Failed to create directory '${dirPath}': ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  return dirPath;
}
function getDateString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}
function getTimeString() {
  const now = new Date();
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  return `${hours}:${minutes}`;
}
function getGitRepoName() {
  const result = runCommand('git rev-parse --show-toplevel');
  if (!result.success) return null;
  return path.basename(result.output);
}
function getRepoIdentity(dir: string, runCmd = runCommand) {
  const target = dir || process.cwd();
  const result = runCmd('git rev-parse --git-common-dir', { cwd: target });
  if (!result.success || !result.output) return null;
  const commonDir = path.resolve(target, result.output);
  try {
    return fs.realpathSync(commonDir);
  } catch {
    return commonDir;
  }
}
function normalizeRepoPath(p: string, platform = process.platform) {
  if (!p) return '';
  let resolved;
  try {
    resolved = fs.realpathSync(p);
  } catch {
    resolved = path.resolve(p);
  }
  const slashed = resolved.replace(/\\/g, '/').replace(/\/+$/, '');
  return platform === 'win32' ? slashed.toLowerCase() : slashed;
}
function sameRepoIdentity(a: string, b: string) {
  if (!a || !b) return false;
  if (normalizeRepoPath(a) === normalizeRepoPath(b)) return true;
  try {
    const sa = fs.statSync(a, { bigint: true });
    const sb = fs.statSync(b, { bigint: true });
    return sa.ino !== 0n && sa.dev === sb.dev && sa.ino === sb.ino;
  } catch {
    return false;
  }
}
function getProjectName() {
  const repoName = getGitRepoName();
  if (repoName) return repoName;
  return path.basename(process.cwd()) || null;
}
function sanitizeSessionId(
  raw: string | Iterable<string> | ArrayLike<string> | null,
) {
  if (!raw || typeof raw !== 'string') return null;
  const hasNonAscii = Array.from(raw).some(
    (char) => char.codePointAt(0)! > 0x7f,
  );
  const normalized = raw.replace(/^\.+/, '');
  const sanitized = normalized
    .replace(/[^a-zA-Z0-9_-]/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
  if (sanitized.length > 0) {
    const suffix = crypto
      .createHash('sha256')
      .update(normalized)
      .digest('hex')
      .slice(0, 6);
    if (WINDOWS_RESERVED_SESSION_IDS.has(sanitized.toUpperCase())) {
      return `${sanitized}-${suffix}`;
    }
    if (!hasNonAscii) return sanitized;
    return `${sanitized}-${suffix}`;
  }
  const meaningful = normalized.replace(/[\s\p{P}]/gu, '');
  if (meaningful.length === 0) return null;
  return crypto
    .createHash('sha256')
    .update(normalized)
    .digest('hex')
    .slice(0, 8);
}
function getSessionIdShort(fallback = 'default') {
  const sessionId = process.env.CLAUDE_SESSION_ID;
  if (sessionId && sessionId.length > 0) {
    const sanitized = sanitizeSessionId(sessionId.slice(-8));
    if (sanitized) return sanitized;
  }
  return (
    sanitizeSessionId(getProjectName()) ||
    sanitizeSessionId(fallback) ||
    'default'
  );
}
function getDateTimeString() {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const hours = String(now.getHours()).padStart(2, '0');
  const minutes = String(now.getMinutes()).padStart(2, '0');
  const seconds = String(now.getSeconds()).padStart(2, '0');
  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}
function findFiles(
  dir: string,
  pattern: string,
  options: { maxAge?: number | null; recursive?: boolean } = {},
) {
  if (!dir || typeof dir !== 'string') return [];
  if (!pattern || typeof pattern !== 'string') return [];
  const { maxAge = null, recursive = false } = options;
  const results: { path: string; mtime: number }[] = [];
  if (!fs.existsSync(dir)) {
    return results;
  }
  const regexPattern = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  const regex = new RegExp(`^${regexPattern}$`);
  function searchDir(currentDir: string) {
    try {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        const fullPath = path.join(currentDir, entry.name);
        if (entry.isFile() && regex.test(entry.name)) {
          let stats;
          try {
            stats = fs.statSync(fullPath);
          } catch {
            continue;
          }
          if (maxAge !== null) {
            const ageInDays =
              (Date.now() - stats.mtimeMs) / (1000 * 60 * 60 * 24);
            if (ageInDays <= maxAge) {
              results.push({ path: fullPath, mtime: stats.mtimeMs });
            }
          } else {
            results.push({ path: fullPath, mtime: stats.mtimeMs });
          }
        } else if (entry.isDirectory() && recursive) {
          searchDir(fullPath);
        }
      }
    } catch (_err) {}
  }
  searchDir(dir);
  results.sort((a, b) => b.mtime - a.mtime);
  return results;
}
async function readStdinJson(
  options: { timeoutMs?: number; maxSize?: number } = {},
) {
  const { timeoutMs = 5000, maxSize = 1024 * 1024 } = options;
  return new Promise((resolve) => {
    let data = '';
    let settled = false;
    let overflowed = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        process.stdin.removeAllListeners('data');
        process.stdin.removeAllListeners('end');
        process.stdin.removeAllListeners('error');
        if (process.stdin.unref) process.stdin.unref();
        if (overflowed) {
          resolve({});
          return;
        }
        try {
          resolve(data.trim() ? JSON.parse(data) : {});
        } catch {
          resolve({});
        }
      }
    }, timeoutMs);
    process.stdin.setEncoding('utf8');
    process.stdin.on('data', (chunk: any) => {
      if (settled) return;
      if (overflowed) return;
      if (data.length + chunk.length > maxSize) {
        overflowed = true;
        data = '';
        process.stderr.write(
          `[readStdinJson] stdin exceeded ${maxSize} bytes; input truncated and treated as empty\n`,
        );
        return;
      }
      data += chunk;
    });
    process.stdin.on('end', () => {
      if (settled) {
        clearTimeout(timer);
        return;
      }
      settled = true;
      clearTimeout(timer);
      if (overflowed) {
        resolve({});
        return;
      }
      try {
        resolve(data.trim() ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    process.stdin.on('error', () => {
      if (settled) {
        clearTimeout(timer);
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolve({});
    });
  });
}
function log(message: string) {
  console.error(message);
}
function output(data: string) {
  if (typeof data === 'object') {
    console.log(JSON.stringify(data));
  } else {
    console.log(data);
  }
}
function readFile(filePath: fs.PathOrFileDescriptor) {
  try {
    return fs.readFileSync(filePath, 'utf8');
  } catch {
    return null;
  }
}
function writeFile(
  filePath: string,
  content: string | NodeJS.ArrayBufferView<ArrayBufferLike>,
) {
  ensureDir(path.dirname(filePath));
  fs.writeFileSync(filePath, content, 'utf8');
}
function appendFile(
  filePath: string,
  content: string | Uint8Array<ArrayBufferLike>,
) {
  ensureDir(path.dirname(filePath));
  fs.appendFileSync(filePath, content, 'utf8');
}
function commandExists(cmd: string) {
  if (!/^[a-zA-Z0-9_.-]+$/.test(cmd)) {
    return false;
  }
  try {
    if (isWindows) {
      const result = spawnSync('where', [cmd], { stdio: 'pipe' });
      return result.status === 0;
    } else {
      const result = spawnSync('which', [cmd], { stdio: 'pipe' });
      return result.status === 0;
    }
  } catch {
    return false;
  }
}
function runCommand(
  cmd: string,
  options:
    | import('node:child_process').ExecSyncOptionsWithStringEncoding
    | import('node:child_process').ExecSyncOptions = {},
) {
  const allowedPrefixes = ['git ', 'node ', 'npx ', 'which ', 'where '];
  if (!allowedPrefixes.some((prefix) => cmd.startsWith(prefix))) {
    return {
      success: false,
      output: 'runCommand blocked: unrecognized command prefix',
    };
  }
  const unquoted = cmd.replace(/"[^"]*"/g, '').replace(/'[^']*'/g, '');
  if (/[;|&\n]/.test(unquoted) || /[`$]/.test(cmd)) {
    return {
      success: false,
      output: 'runCommand blocked: shell metacharacters not allowed',
    };
  }
  try {
    const result = execSync(cmd, {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...options,
    });
    return { success: true, output: (result as string).trim() };
  } catch (err) {
    return {
      success: false,
      output:
        (err as { stderr: any }).stderr ||
        (err instanceof Error ? err.message : String(err)),
    };
  }
}
function isGitRepo(options: import('node:child_process').ExecSyncOptions = {}) {
  return runCommand('git rev-parse --git-dir', options).success;
}
function getGitModifiedFiles(
  patterns: string[] = [],
  options: import('node:child_process').ExecSyncOptions = {},
) {
  if (!isGitRepo(options)) return [];
  const result = spawnSync(
    'git',
    ['-c', 'diff.relative=false', 'diff', '--name-only', '-z', 'HEAD'],
    {
      encoding: 'utf8',
      stdio: ['pipe', 'pipe', 'pipe'],
      ...options,
    },
  );
  if (result.error || result.status !== 0) return [];
  let files = (result.stdout as string).split('\0').filter(Boolean);
  if (patterns.length > 0) {
    const compiled: RegExp[] = [];
    for (const pattern of patterns) {
      if (typeof pattern !== 'string' || pattern.length === 0) continue;
      try {
        compiled.push(new RegExp(pattern));
      } catch {}
    }
    if (compiled.length > 0) {
      files = files.filter((file: any) =>
        compiled.some((regex) => regex.test(file)),
      );
    }
  }
  return files;
}
function replaceInFile(
  filePath: any,
  search: string | RegExp,
  replace: string,
  options: { all?: boolean } = {},
) {
  const content = readFile(filePath);
  if (content === null) return false;
  try {
    let newContent;
    if (options.all && typeof search === 'string') {
      newContent = content.replaceAll(search, replace);
    } else {
      newContent = content.replace(search, replace);
    }
    writeFile(filePath, newContent);
    return true;
  } catch (err) {
    log(
      `[Utils] replaceInFile failed for ${filePath}: ${err instanceof Error ? err.message : String(err)}`,
    );
    return false;
  }
}
function countInFile(filePath: any, pattern: string | RegExp) {
  const content = readFile(filePath);
  if (content === null) return 0;
  let regex;
  try {
    if (pattern instanceof RegExp) {
      regex = new RegExp(
        pattern.source,
        pattern.flags.includes('g') ? pattern.flags : pattern.flags + 'g',
      );
    } else if (typeof pattern === 'string') {
      regex = new RegExp(pattern, 'g');
    } else {
      return 0;
    }
  } catch {
    return 0;
  }
  const matches = content.match(regex);
  return matches ? matches.length : 0;
}
function stripAnsi(str: string) {
  if (typeof str !== 'string') return '';
  return str.replace(
    /\x1b(?:\[[0-9;?]*[A-Za-z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|\([A-Z]|[A-Z])/g,
    '',
  );
}
function grepFile(filePath: any, pattern: string | RegExp) {
  const content = readFile(filePath);
  if (content === null) return [];
  let regex;
  try {
    if (pattern instanceof RegExp) {
      const flags = pattern.flags.replace('g', '');
      regex = new RegExp(pattern.source, flags);
    } else {
      regex = new RegExp(pattern);
    }
  } catch {
    return [];
  }
  const lines = content.split('\n');
  const results: { lineNumber: number; content: string }[] = [];
  lines.forEach((line: string, index: number) => {
    if (regex.test(line)) {
      results.push({ lineNumber: index + 1, content: line });
    }
  });
  return results;
}
export {
  isWindows,
  isMacOS,
  isLinux,
  getHomeDir,
  getAgentDataHome,
  getClaudeDir,
  getSessionsDir,
  getLegacySessionsDir,
  getSessionSearchDirs,
  getLearnedSkillsDir,
  getTempDir,
  ensureDir,
  getDateString,
  getTimeString,
  getDateTimeString,
  sanitizeSessionId,
  getSessionIdShort,
  getGitRepoName,
  getRepoIdentity,
  normalizeRepoPath,
  sameRepoIdentity,
  getProjectName,
  findFiles,
  readFile,
  writeFile,
  appendFile,
  replaceInFile,
  countInFile,
  grepFile,
  stripAnsi,
  readStdinJson,
  log,
  output,
  commandExists,
  runCommand,
  isGitRepo,
  getGitModifiedFiles,
};
