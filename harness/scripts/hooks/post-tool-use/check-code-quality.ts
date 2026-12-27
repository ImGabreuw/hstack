import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { getLinterInvocation } from '../../core/policies/quality/validate-commit-quality.ts';
import {
  findProjectRoot,
  detectFormatter,
  resolveFormatterBin,
} from '../../infrastructure/formatting/resolve-formatter.ts';
const MAX_STDIN = 1024 * 1024;
function exec(command: string, args: any[], cwd = process.cwd()) {
  const invocation = getLinterInvocation(command, args);
  return spawnSync(invocation.command, invocation.args, {
    ...(invocation.options as import('node:child_process').SpawnSyncOptionsWithStringEncoding),
    shell: false,
    cwd,
    env: invocation.options.env || process.env,
    timeout: 15000,
  });
}
function log(msg: string) {
  process.stderr.write(`${msg}\n`);
}
function maybeRunQualityGate(filePath: fs.PathLike) {
  if (!filePath) {
    return;
  }
  filePath = fs.realpathSync(filePath);
  const ext = path.extname(filePath).toLowerCase();
  const fix =
    String(process.env.CLAUDE_QUALITY_GATE_FIX || '').toLowerCase() === 'true';
  const strict =
    String(process.env.CLAUDE_QUALITY_GATE_STRICT || '').toLowerCase() ===
    'true';
  if (['.ts', '.tsx', '.js', '.jsx', '.json', '.md'].includes(ext)) {
    const projectRoot = findProjectRoot(path.dirname(filePath));
    const formatter = detectFormatter(projectRoot);
    if (formatter === 'biome') {
      if (['.ts', '.tsx', '.js', '.jsx'].includes(ext)) {
        return;
      }
      const resolved = resolveFormatterBin(projectRoot, 'biome');
      if (!resolved) return;
      const args = [...resolved.prefix, 'check', filePath];
      if (fix) args.push('--write');
      const result = exec(resolved.bin, args, projectRoot);
      if (result.status !== 0 && strict) {
        log(`[QualityGate] Biome check failed for ${filePath}`);
      }
      return;
    }
    if (formatter === 'prettier') {
      const resolved = resolveFormatterBin(projectRoot, 'prettier');
      if (!resolved) return;
      const args = [...resolved.prefix, fix ? '--write' : '--check', filePath];
      const result = exec(resolved.bin, args, projectRoot);
      if (result.status !== 0 && strict) {
        log(`[QualityGate] Prettier check failed for ${filePath}`);
      }
      return;
    }
    return;
  }
  if (ext === '.go') {
    if (fix) {
      const r = exec('gofmt', ['-w', filePath]);
      if (r.status !== 0 && strict) {
        log(`[QualityGate] gofmt failed for ${filePath}`);
      }
    } else if (strict) {
      const r = exec('gofmt', ['-l', filePath]);
      if (r.status !== 0) {
        log(`[QualityGate] gofmt failed for ${filePath}`);
      } else if (r.stdout && r.stdout.trim()) {
        log(`[QualityGate] gofmt check failed for ${filePath}`);
      }
    }
    return;
  }
  if (ext === '.py') {
    const args = ['format'];
    if (!fix) args.push('--check');
    args.push(filePath);
    const r = exec('ruff', args);
    if (r.status !== 0 && strict) {
      log(`[QualityGate] Ruff check failed for ${filePath}`);
    }
  }
}
function run(rawInput: string) {
  try {
    const input = JSON.parse(rawInput);
    const filePath = String(input.tool_input?.file_path || '');
    maybeRunQualityGate(filePath);
  } catch {}
  return rawInput;
}
if (import.meta.main) {
  let raw = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk: any) => {
    if (raw.length < MAX_STDIN) {
      const remaining = MAX_STDIN - raw.length;
      raw += chunk.substring(0, remaining);
    }
  });
  process.stdin.on('end', () => {
    const result = run(raw);
    process.stdout.write(result);
  });
}
export { run };
