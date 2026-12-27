import crypto from 'node:crypto';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  findProjectRoot,
  detectFormatter,
  resolveFormatterBin,
} from '../../infrastructure/formatting/resolve-formatter.ts';
import { resolveHookSessionId } from '../../core/protocol/hook-session.ts';
import { getLinterInvocation } from '../../core/policies/quality/validate-commit-quality.ts';
const MAX_DIAGNOSTICS = 10;
const MAX_STOP_REASON_LENGTH = 4000;
const TRUNCATED_MARK = ' [truncated]';
const TSC_MAX_BUFFER_BYTES = 64 * 1024 * 1024;
const DEFAULT_TOTAL_BUDGET_MS = 270000;
const MAX_TOTAL_BUDGET_MS = 270000;
function getTotalBudgetMs(env = process.env) {
  const raw = String(env.CLAUDE_STOP_FORMAT_TYPECHECK_BUDGET_MS || '').trim();
  if (!/^\d+$/.test(raw)) return DEFAULT_TOTAL_BUDGET_MS;
  const parsed = Number(raw);
  return Number.isSafeInteger(parsed) && parsed > 0
    ? Math.min(parsed, MAX_TOTAL_BUDGET_MS)
    : DEFAULT_TOTAL_BUDGET_MS;
}
function getPerBatchBudgetMs(totalBudgetMs: number, totalBatches: number) {
  return totalBatches > 0
    ? Math.max(1, Math.floor(totalBudgetMs / totalBatches))
    : 60000;
}
function parseAccumulator(raw: string) {
  return [
    ...new Set(
      raw
        .split('\n')
        .map((l: string) => l.trim())
        .filter(Boolean),
    ),
  ];
}
function isPluginClonePath(
  filePath: unknown,
  cwd = process.cwd(),
  homeDir = os.homedir(),
) {
  const resolved = path.resolve(filePath as string);
  const roots = [path.join(cwd, '.claude', 'plugins')];
  if (homeDir) roots.push(path.join(homeDir, '.claude', 'plugins'));
  roots.push(
    path.join(
      (
        require('../../infrastructure/claude-home.ts') as typeof import('../../infrastructure/claude-home.ts')
      ).resolveClaudeHome(),
      'plugins',
    ),
  );
  return roots.some((root) => {
    const rel = path.relative(root, resolved);
    return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
  });
}
function getAccumFile(rawSessionId: string) {
  const raw =
    rawSessionId ||
    crypto.createHash('sha1').update(process.cwd()).digest('hex').slice(0, 12);
  const sessionId = raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64);
  return path.join(os.tmpdir(), `claude-edited-${sessionId}.txt`);
}
function formatBatch(projectRoot: any, files: any[], timeoutMs: number) {
  const formatter = detectFormatter(projectRoot);
  if (!formatter) return;
  const resolved = resolveFormatterBin(projectRoot, formatter);
  if (!resolved) return;
  const existingFiles = files.filter((f: fs.PathLike) => fs.existsSync(f));
  if (existingFiles.length === 0) return;
  const fileArgs =
    formatter === 'biome'
      ? [...resolved.prefix, 'check', '--write', ...existingFiles]
      : [...resolved.prefix, '--write', ...existingFiles];
  try {
    if (process.platform === 'win32' && resolved.bin.endsWith('.cmd')) {
      const invocation = getLinterInvocation(
        resolved.bin,
        fileArgs,
        process.platform,
      );
      const result = spawnSync(invocation.command, invocation.args, {
        ...(invocation.options as import('node:child_process').SpawnSyncOptionsWithStringEncoding),
        cwd: projectRoot,
        timeout: timeoutMs,
        shell: false,
      });
      if (result.error) throw result.error;
    } else {
      execFileSync(resolved.bin, fileArgs, {
        cwd: projectRoot,
        stdio: ['pipe', 'pipe', 'pipe'],
        timeout: timeoutMs,
      });
    }
  } catch {}
}
function findTsConfigDir(filePath: string) {
  let dir = path.dirname(filePath);
  const fsRoot = path.parse(dir).root;
  let depth = 0;
  while (dir !== fsRoot && depth < 20) {
    if (fs.existsSync(path.join(dir, 'tsconfig.json'))) return dir;
    dir = path.dirname(dir);
    depth++;
  }
  return null;
}
function diagnosticFile(line: string) {
  const location = /^(.+?)\(\d+,\d+\): /.exec(line);
  return location ? location[1]!.replace(/\\/g, '/') : null;
}
function diagnosticMatchesFile(line: any, paths: any) {
  const file = diagnosticFile(line);
  if (file === null) return false;
  for (const candidate of paths) {
    if (file === candidate.replace(/\\/g, '/')) return true;
  }
  return false;
}
function typecheckBatch(
  tsConfigDir: string,
  editedFiles: any,
  timeoutMs: number,
) {
  const isWin = process.platform === 'win32';
  const npxBin = isWin ? 'npx.cmd' : 'npx';
  const args = ['tsc', '--noEmit', '--pretty', 'false'];
  const result = spawnSync(npxBin, args, {
    cwd: tsConfigDir,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'pipe'],
    timeout: timeoutMs,
    maxBuffer: TSC_MAX_BUFFER_BYTES,
    shell: isWin,
  });
  const overflowed =
    (result.error as NodeJS.ErrnoException | undefined)?.code === 'ENOBUFS';
  if (result.error || result.signal || !Number.isInteger(result.status)) {
    const detail = result.error
      ? (result.error as NodeJS.ErrnoException).code || result.error.message
      : result.signal || 'missing exit status';
    process.stderr.write(
      `[Hook] TypeScript check could not complete in ${tsConfigDir}: ${detail}\n`,
    );
    if (!overflowed) return [];
  } else if (result.status! <= 0) {
    return [];
  }
  const isTscError = (line: string | undefined) =>
    /^.+?\(\d+,\d+\): error TS\d+:\s+\S/.test(line!);
  const lines = [result.stdout, result.stderr]
    .filter((stream) => typeof stream === 'string')
    .flatMap((stream) => {
      const streamLines = stream.split(/\r\n?|[\n\u2028\u2029]/);
      const complete = overflowed ? streamLines.slice(0, -1) : streamLines;
      const cutOff = overflowed ? streamLines[streamLines.length - 1] : '';
      const errors = complete.filter(isTscError);
      return isTscError(cutOff) ? [...errors, cutOff + TRUNCATED_MARK] : errors;
    });
  const firstLinesByFile = new Map();
  lines.forEach((line, index) => {
    const file = diagnosticFile(line);
    const found = firstLinesByFile.get(file) || [];
    if (file !== null && found.length < MAX_DIAGNOSTICS)
      firstLinesByFile.set(file, [...found, index]);
  });
  let diagnostics: any[] = [];
  for (const filePath of editedFiles) {
    const relPath = path.relative(tsConfigDir, filePath);
    const names = new Set(
      [filePath, relPath].map((name) => name.replace(/\\/g, '/')),
    );
    const relevantLines = [...names]
      .flatMap((name) => firstLinesByFile.get(name) || [])
      .sort((a, b) => a - b)
      .slice(0, MAX_DIAGNOSTICS)
      .map((index) => lines[index]);
    if (relevantLines.length > 0) {
      process.stderr.write(
        `[Hook] TypeScript errors in ${path.basename(filePath)}:\n`,
      );
      relevantLines.forEach((line) => process.stderr.write(line + '\n'));
      const qualified = relevantLines.map((line) =>
        line!.replace(/^.+?(?=\(\d+,\d+\): )/, () => filePath),
      );
      diagnostics = diagnostics.concat(qualified).slice(0, MAX_DIAGNOSTICS);
    }
  }
  return diagnostics;
}
function main(sessionId: string) {
  const accumFile = getAccumFile(sessionId);
  let raw;
  try {
    raw = fs.readFileSync(accumFile, 'utf8');
    fs.unlinkSync(accumFile);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'ENOENT')
      process.stderr.write('[Hook] Could not consume the edit accumulator\n');
    return;
  }
  const files = parseAccumulator(raw);
  if (files.length === 0) return;
  const byProjectRoot = new Map();
  for (const filePath of files) {
    if (!/\.(?:[cm]?[jt]s|[jt]sx)$/.test(filePath)) continue;
    if (isPluginClonePath(filePath)) continue;
    const resolved = path.resolve(filePath as string);
    if (!fs.existsSync(resolved)) continue;
    const root = findProjectRoot(path.dirname(resolved));
    if (!byProjectRoot.has(root)) byProjectRoot.set(root, []);
    byProjectRoot.get(root).push(resolved);
  }
  const byTsConfigDir = new Map();
  for (const filePath of files) {
    if (!/\.(?:[cm]?ts|tsx)$/.test(filePath)) continue;
    if (isPluginClonePath(filePath)) continue;
    const resolved = path.resolve(filePath as string);
    if (!fs.existsSync(resolved)) continue;
    const tsDir = findTsConfigDir(resolved);
    if (!tsDir) continue;
    if (!byTsConfigDir.has(tsDir)) byTsConfigDir.set(tsDir, []);
    byTsConfigDir.get(tsDir).push(resolved);
  }
  const totalBatches = byProjectRoot.size + byTsConfigDir.size;
  const totalBudgetMs = getTotalBudgetMs();
  const perBatchMs = getPerBatchBudgetMs(totalBudgetMs, totalBatches);
  for (const [root, batch] of byProjectRoot)
    formatBatch(root, batch, perBatchMs);
  let diagnostics: any[] = [];
  for (const [tsDir, batch] of byTsConfigDir) {
    diagnostics = diagnostics
      .concat(typecheckBatch(tsDir, batch, perBatchMs))
      .slice(0, MAX_DIAGNOSTICS);
  }
  return diagnostics;
}
function run(rawInput: string) {
  try {
    const diagnostics = main(resolveHookSessionId(rawInput));
    if (diagnostics && diagnostics.length) {
      const event = JSON.parse(rawInput);
      const active = event?.stop_hook_active;
      if (
        event?.hook_event_name === 'Stop' &&
        (active === false || active === undefined)
      ) {
        const guidance =
          process.env.CLAUDE_STOP_BUILD_FIX === '1'
            ? 'Use the /build-fix workflow for one repair attempt limited to the reported edited files. ' +
              'Re-run the project typecheck. Report remaining errors if the fix fails or requires broader changes.\n\n'
            : '';
        let reason = guidance + diagnostics.join('\n');
        if (reason.length > MAX_STOP_REASON_LENGTH) {
          let cut = MAX_STOP_REASON_LENGTH - TRUNCATED_MARK.length;
          const last = reason.charCodeAt(cut - 1);
          if (last >= 0xd800 && last <= 0xdbff) cut -= 1;
          reason = reason.slice(0, cut) + TRUNCATED_MARK;
        }
        return JSON.stringify({ decision: 'block', reason });
      }
    }
  } catch (err) {
    process.stderr.write(
      `[Hook] format-and-typecheck-edited-files error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
  }
  return rawInput;
}
if (import.meta.main) {
  (
    require('../../infrastructure/hook-input.ts') as typeof import('../../infrastructure/hook-input.ts')
  ).runHandlerCli(run);
}
export {
  diagnosticMatchesFile,
  run,
  parseAccumulator,
  isPluginClonePath,
  getTotalBudgetMs,
  getPerBatchBudgetMs,
};
